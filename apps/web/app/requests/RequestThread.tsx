import { useMutation, useQuery } from "convex/react";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import NeonButton from "@/components/modules/NeonButton";
import { Checkbox } from "@/components/primitives/Checkbox";
import { Textarea } from "@/components/primitives/Textarea";
import { api } from "@/convex/_generated/api";
import { writeErrorMessage } from "@/app/collection/final/data/store";
import { PLATFORM_NAME } from "@/lib/marketplace/listing-copy";
import { REQUEST_COPY } from "@/lib/requests/copy";
import type { RequestEvent, RequestResolution, RequestSide } from "@/lib/requests/types";
import { statusPill } from "./statusPill";
import { eventLine, messageTime, PHOTO_THREAD_COPY, senderWord, THREAD_COPY, type ThreadSide } from "./threadCopy";

/** A callback ref the page hands down to take the keyboard to the heading when a thread opens. */
type HeadingRef = (el: HTMLHeadingElement | null) => void;

/** Said, politely, when the other side writes while the thread is open. Keyed by the reader's side. */
export const NEW_MESSAGE_COPY: Record<ThreadSide, string> = {
  collector: "New message from our crew.",
  crew: "New message from the collector.",
};

/**
 * What a crew action in the composer can read and do. It acts on the words in
 * the reply box: `run` holds the thread busy while `task` goes, clears a stale
 * "Sent." and shows a refusal in the thread's own alert; `refuse` answers a
 * missing note on the box itself; `clear` empties the box after the action used it.
 */
export interface ComposerControls {
  draft: string;
  busy: boolean;
  run: (task: () => Promise<void>) => Promise<void>;
  refuse: (message: string) => void;
  clear: () => void;
}

const ComposerContext = createContext<ComposerControls | null>(null);

/** The reply box's controls, for a button passed as `composerActions`. */
export function useComposer(): ComposerControls {
  const controls = useContext(ComposerContext);
  if (!controls) throw new Error("useComposer is for the buttons a thread's composerActions renders.");
  return controls;
}

interface ThreadMessage {
  _id: string;
  from: RequestSide;
  body?: string;
  event?: RequestEvent;
  resolution?: RequestResolution;
  at: number;
}

/**
 * NEO-720 — one request's conversation, the same for every kind and for both
 * sides: a header, the kind's own panel (passed in), the timeline, and a reply
 * box. The collector side can also close; the crew's close actions belong to
 * the crew's kind panels, so on the crew side the thread offers Reply alone.
 *
 * Opening a thread marks it read, once per id. A reply on a closed request
 * reopens it (the engine does that); the box says so. The thread fills its
 * container: the page around it owns the panes and the scrolling.
 *
 * `onClosed` is called after the collector closes the request. On the crew
 * side, `alsoGroupLabel` adds an unchecked checkbox under the reply box that
 * sends the same words to every other collector's open request on the set
 * (`crewReply`'s `alsoGroup`). `composerActions` puts a kind's own buttons
 * beside Send (the sync review's Mark fixed and Not a bug), acting on the
 * words in the one box; `composerHint` is the line under the box that says
 * what those words do, `placeholder` an example that is plainly not real text,
 * `replyLabel` the box's name when it does more than reply. `goneText`
 * words the line a thread that has gone leaves (NEO-381: a photo suggestion
 * just withdrawn); absent, it is `THREAD_COPY.gone`.
 *
 * NEO-381 — on a photo suggestion the collector's way out is the panel's
 * Withdraw, so the thread offers no Close request there.
 */
export function RequestThread({
  side,
  id,
  panel,
  onClosed,
  alsoGroupLabel,
  headingRef,
  composerActions,
  composerHint,
  placeholder,
  replyLabel,
  goneText,
}: {
  side: ThreadSide;
  id: string;
  panel?: ReactNode;
  onClosed?: () => void;
  alsoGroupLabel?: string;
  headingRef?: HeadingRef;
  composerActions?: ReactNode;
  composerHint?: string;
  placeholder?: string;
  replyLabel?: string;
  goneText?: string;
}) {
  // Keyed, so a draft, a confirm or a status line never follows the reader to the next thread.
  return (
    <Thread
      key={`${side}:${id}`}
      side={side}
      id={id}
      panel={panel}
      onClosed={onClosed}
      alsoGroupLabel={alsoGroupLabel}
      headingRef={headingRef}
      composerActions={composerActions}
      composerHint={composerHint}
      placeholder={placeholder}
      replyLabel={replyLabel}
      goneText={goneText}
    />
  );
}

function Thread({
  side,
  id,
  panel,
  onClosed,
  alsoGroupLabel,
  headingRef,
  composerActions,
  composerHint,
  placeholder,
  replyLabel,
  goneText,
}: {
  side: ThreadSide;
  id: string;
  panel?: ReactNode;
  onClosed?: () => void;
  alsoGroupLabel?: string;
  headingRef?: HeadingRef;
  composerActions?: ReactNode;
  composerHint?: string;
  placeholder?: string;
  replyLabel?: string;
  goneText?: string;
}) {
  const collectorData = useQuery(api.requests.thread, side === "collector" ? { id } : "skip");
  const crewData = useQuery(api.requests.crewThread, side === "crew" ? { id } : "skip");
  const data = side === "collector" ? collectorData : crewData;

  const collectorMarkRead = useMutation(api.requests.markRead);
  const crewMarkRead = useMutation(api.requests.crewMarkRead);
  const loaded = !!data;
  const marked = useRef(false);
  useEffect(() => {
    if (!loaded || marked.current) return;
    marked.current = true;
    // Reading is best effort: a refusal here never gets in the way of the thread.
    void (side === "collector" ? collectorMarkRead({ id }) : crewMarkRead({ id })).catch(() => {});
  }, [loaded, side, id, collectorMarkRead, crewMarkRead]);

  // A thread that was there and is not (withdrawn from its panel) leaves the keyboard on its message.
  const goneLine = useRef<HTMLParagraphElement>(null);
  const wasLoaded = useRef(false);
  useEffect(() => {
    if (data) wasLoaded.current = true;
    else if (data === null && wasLoaded.current) goneLine.current?.focus();
  }, [data]);

  if (data === undefined) return <p role="status" aria-busy="true" className="text-sm text-ink-3">Loading…</p>;
  if (data === null) {
    return (
      <p ref={goneLine} tabIndex={-1} role="status" className="rounded-md text-sm text-ink-2 focus-outline">
        {goneText ?? THREAD_COPY.gone}
      </p>
    );
  }

  const { request, messages, truncated } = data;
  const platform = request.kind === "sync" ? PLATFORM_NAME[request.subject.platform] : undefined;
  return (
    <Open
      side={side}
      id={id}
      label={request.label}
      platform={platform}
      // The collector's own list words it: "Your move", "Fixed", "Closed"; the crew's review shows its own outcome.
      status={side === "collector" ? statusPill(request) : undefined}
      closed={request.state === "closed"}
      photo={request.kind === "photo"}
      messages={messages}
      truncated={truncated}
      panel={panel}
      onClosed={onClosed}
      alsoGroupLabel={alsoGroupLabel}
      headingRef={headingRef}
      composerActions={composerActions}
      composerHint={composerHint}
      placeholder={placeholder}
      replyLabel={replyLabel}
    />
  );
}

function Open({
  side,
  id,
  label,
  platform,
  status,
  closed,
  photo,
  messages,
  truncated,
  panel,
  onClosed,
  alsoGroupLabel,
  headingRef,
  composerActions,
  composerHint,
  placeholder,
  replyLabel,
}: {
  side: ThreadSide;
  id: string;
  label: string;
  platform: string | undefined;
  status: { word: string; cls: string } | undefined;
  closed: boolean;
  /** A photo suggestion: a reply never reopens it. */
  photo: boolean;
  messages: ThreadMessage[];
  truncated: boolean;
  panel?: ReactNode;
  onClosed?: () => void;
  alsoGroupLabel?: string;
  headingRef?: HeadingRef;
  composerActions?: ReactNode;
  composerHint?: string;
  placeholder?: string;
  replyLabel?: string;
}) {
  const collectorReply = useMutation(api.requests.reply);
  const crewReply = useMutation(api.requests.crewReply);
  const closeRequest = useMutation(api.requests.close);

  const [draft, setDraft] = useState("");
  // Which thing is running: only a send turns the Send label to "Sending…"; any of them holds the thread busy.
  const [busyWith, setBusyWith] = useState<"send" | "action" | "close" | null>(null);
  const busy = busyWith !== null;
  const [alsoGroup, setAlsoGroup] = useState(false);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  // The box was left empty for an action that needs words: it says so, and the alert describes it.
  const [needsWords, setNeedsWords] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();
  const problemId = useId();

  const [confirming, setConfirming] = useState(false);
  const keepButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const questionId = useId();
  const headingId = useId();
  // The keyboard follows the question: onto "Keep it open", and back to the ask when kept.
  const opened = useRef(false);
  useEffect(() => {
    if (confirming) keepButton.current?.focus();
    else if (opened.current) closeButton.current?.focus();
    opened.current = confirming;
  }, [confirming]);

  // A message from the other side that shows up after the first load is said
  // aloud, once; the list itself is not a live region. Sending clears it so the
  // next arrival changes the text and is said again.
  const seen = useRef<Set<string> | null>(null);
  const [arrived, setArrived] = useState("");
  useEffect(() => {
    if (seen.current === null) {
      seen.current = new Set(messages.map((m) => m._id));
      return;
    }
    const known = seen.current;
    const fresh = messages.filter((m) => !known.has(m._id));
    for (const m of fresh) known.add(m._id);
    if (fresh.some((m) => m.from !== side)) setArrived(NEW_MESSAGE_COPY[side]);
  }, [messages, side]);

  const send = async () => {
    if (busy) return;
    const body = draft.trim();
    if (!body) {
      setNote("");
      setNeedsWords(false);
      setProblem(REQUEST_COPY.bodyEmpty);
      return;
    }
    setBusyWith("send");
    setProblem(null);
    setNeedsWords(false);
    setNote("");
    try {
      if (side === "collector") {
        const { reopened } = await collectorReply({ id, body });
        setNote(reopened ? THREAD_COPY.sentReopened : THREAD_COPY.sent);
      } else {
        await crewReply({ id, body, ...(alsoGroupLabel && alsoGroup ? { alsoGroup: true } : {}) });
        setNote(THREAD_COPY.sent);
        setAlsoGroup(false);
      }
      setDraft("");
      setArrived("");
      field.current?.focus();
    } catch (err) {
      setProblem(writeErrorMessage(err));
    } finally {
      setBusyWith(null);
    }
  };

  const controls: ComposerControls = {
    draft,
    busy,
    run: async (task) => {
      if (busy) return;
      setBusyWith("action");
      setProblem(null);
      setNeedsWords(false);
      // A stale "Sent." never reads as this action's result.
      setNote("");
      try {
        await task();
      } catch (err) {
        setProblem(writeErrorMessage(err));
      } finally {
        setBusyWith(null);
      }
    },
    refuse: (message) => {
      setNote("");
      setNeedsWords(true);
      setProblem(message);
      field.current?.focus();
    },
    clear: () => {
      setDraft("");
      setNote("");
    },
  };

  const close = async () => {
    if (busy) return;
    setBusyWith("close");
    setProblem(null);
    setNote("");
    try {
      await closeRequest({ id });
      // Focus stays on the reply box below, so the confirm's restore must not run.
      opened.current = false;
      setConfirming(false);
      setNote(THREAD_COPY.closed);
      // The Close button is gone now; the reply box is where the keyboard goes on.
      field.current?.focus();
      onClosed?.();
    } catch (err) {
      setProblem(writeErrorMessage(err));
    } finally {
      setBusyWith(null);
    }
  };

  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className="text-base font-semibold text-ink [overflow-wrap:anywhere] focus:outline-none"
          >
            {label}
          </h2>
          {(platform || status) && (
            <p className="mt-1 flex flex-wrap items-center gap-1.5">
              {platform && (
                <span className="shrink-0 rounded-full border border-rule-strong px-2 py-0.5 text-xs text-ink-2">{platform}</span>
              )}
              {status && <span className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${status.cls}`}>{status.word}</span>}
            </p>
          )}
        </div>
        {side === "collector" && !closed && !photo && !confirming && (
          <NeonButton
            ref={closeButton}
            type="button"
            variant="secondary"
            outline
            onClick={() => setConfirming(true)}
          >
            {THREAD_COPY.closeRequest}
          </NeonButton>
        )}
      </header>

      {confirming && (
        <div
          role="group"
          aria-label={THREAD_COPY.closeGroup}
          aria-describedby={questionId}
          className="space-y-2 rounded-md border border-rule-strong p-2"
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            // Escape answers the question, never the pane around it.
            e.preventDefault();
            if (!busy) setConfirming(false);
          }}
        >
          <p id={questionId} className="text-sm text-ink">
            {THREAD_COPY.closeQuestion}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <NeonButton
              ref={keepButton}
              type="button"
              variant="secondary"
              outline
              aria-disabled={busy || undefined}
              onClick={() => !busy && setConfirming(false)}
            >
              {THREAD_COPY.keepOpen}
            </NeonButton>
            <NeonButton type="button" variant="primary" aria-disabled={busy || undefined} onClick={() => void close()}>
              {busy ? THREAD_COPY.closing : THREAD_COPY.closeIt}
            </NeonButton>
          </div>
        </div>
      )}

      {panel}

      <div className="space-y-2">
        {truncated && <p className="text-xs text-ink-3">{THREAD_COPY.truncated}</p>}
        <p role="status" className="sr-only">
          {arrived}
        </p>
        <ol aria-label="Messages" className="space-y-2">
          {messages.map((m) => (
            <Message key={m._id} reader={side} message={m} />
          ))}
        </ol>
      </div>

      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <Textarea
          ref={field}
          label={replyLabel ?? THREAD_COPY.replyLabel[side]}
          placeholder={closed && !photo ? THREAD_COPY.closedPlaceholder : placeholder}
          value={draft}
          aria-invalid={needsWords || undefined}
          aria-describedby={[composerHint ? hintId : undefined, needsWords ? problemId : undefined].filter(Boolean).join(" ") || undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            if (needsWords && e.target.value.trim()) {
              setNeedsWords(false);
              setProblem(null);
            }
          }}
        />
        {composerHint && (
          <p id={hintId} className="text-sm text-ink-3">
            {composerHint}
          </p>
        )}
        {side === "crew" && alsoGroupLabel && (
          <Checkbox label={alsoGroupLabel} checked={alsoGroup} onChange={(e) => setAlsoGroup(e.target.checked)} />
        )}
        <div className="flex flex-col items-end gap-1">
          <div className="flex flex-wrap justify-end gap-2">
            {composerActions && <ComposerContext.Provider value={controls}>{composerActions}</ComposerContext.Provider>}
            <NeonButton type="submit" variant="primary" aria-disabled={busy || undefined}>
              {busyWith === "send" ? THREAD_COPY.sending : THREAD_COPY.send}
            </NeonButton>
          </div>
          {closed && (
            <p className="text-xs text-ink-3">
              {photo ? PHOTO_THREAD_COPY.staysClosed[side] : THREAD_COPY.reopensFor[side]}
            </p>
          )}
        </div>
        {/* Both mounted from the start so each is announced; empty, each hides itself. */}
        <p role="status" className="text-sm text-neon-green-text empty:hidden">
          {note}
        </p>
        <p id={problemId} role="alert" className="text-sm text-neon-pink-text empty:hidden">
          {problem}
        </p>
      </form>
    </section>
  );
}

function Message({ reader, message: m }: { reader: ThreadSide; message: ThreadMessage }) {
  const sender = senderWord(reader, m.from);
  return (
    <>
      {m.event && (
        <li className="px-1 text-xs text-ink-3">
          {eventLine(reader, { from: m.from, event: m.event, resolution: m.resolution })}{" "}
          <time dateTime={new Date(m.at).toISOString()}>{messageTime(m.at)}</time>
        </li>
      )}
      {m.body && (
        <li
          className={`space-y-1 rounded-md border border-rule-strong px-3 py-2 ${
            // The other side's words (relative to the reader) carry a rule in the Requests tab's amber, on a raised ground.
            m.from !== reader ? "border-l-[3px] border-l-pick-amber-rule bg-raised" : ""
          }`}
        >
          <p className="text-xs text-ink-3">
            <span className="text-sm font-semibold text-ink">{sender}</span>{" "}
            <time dateTime={new Date(m.at).toISOString()}>{messageTime(m.at)}</time>
          </p>
          <p className="whitespace-pre-wrap text-sm text-ink-2 [overflow-wrap:anywhere]">{m.body}</p>
        </li>
      )}
    </>
  );
}
