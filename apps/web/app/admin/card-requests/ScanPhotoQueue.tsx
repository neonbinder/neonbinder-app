import * as Sentry from "@sentry/react";
import { useConvex, useMutation, usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useCallback, useEffect, useEffectEvent, useId, useRef, useState, type Ref } from "react";
import NoticeLine from "@/app/collection/prototypes/p1/notice";
import { writeErrorMessage } from "@/app/collection/final/data/store";
import { useFloatingClearance, useStatusLine } from "@/app/collection/final/statusLine";
import { cardName, checklistTitle, versionWords } from "@/app/admin/reference-scans/checklistWords";
import { ConfirmDialog } from "@/components/modules/confirm-dialog";
import NeonButton from "@/components/modules/NeonButton";
import { Checkbox } from "@/components/primitives/Checkbox";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { MAX_REVIEW_PHOTOS_PER_CALL, waitingFirst } from "@/convex/lib/photoReview";
import { isEditableTarget } from "@/lib/dom/is-editable-target";

/**
 * NEO-976 — `/admin/card-requests?kind=photos`: the photos collectors shared as
 * stock photos, for an admin to approve or reject. A live one is already shown
 * (approving marks it reviewed, rejecting takes it down); a waiting one is
 * shown to nobody until it is approved. Nothing here says whose photo is whose.
 *
 * Two panes, as the rest of Collector Requests: the checklists with something
 * to review (those with waiting photos first), and the open one's photos (`&open=<checklist id>`, which the page
 * pushes, so Back returns to the list). A card's front and back from one copy
 * sit together (`pairKey`); every photo, a selection, or a whole checklist can
 * be decided. Rejecting offers Undo on the app's status line (and Ctrl/⌘+Z),
 * which sits ahead of the photos in the tab order; rejecting a whole checklist
 * asks first.
 *
 * One save at a time: a photo's Approve or Reject pressed during one waits its
 * turn. A checklist finished here opens the next one by itself.
 *
 * The checklist list counts many rows, so it is read on demand and again after
 * each action, never subscribed to; while a whole-checklist pass finishes in
 * the background, its line is looked at until the counts stop moving. The open
 * checklist's photos are a live paged query, so a decided photo leaves it by
 * itself.
 */

type ListPage = FunctionReturnType<typeof api.catalogPhotos.reviewChecklists>;
type ChecklistRow = ListPage["checklists"][number];
type Photo = FunctionReturnType<typeof api.catalogPhotos.reviewPhotos>["page"][number];

/** Photos asked for at a time. */
export const PHOTO_PAGE = 24;

/** Between looks at a checklist whose pass is finishing in the background, and the most looks taken. */
export const SETTLE_MS = 2000;
const SETTLE_LOOKS = 30;

/** A decision being saved, or waiting its turn: what it is, and the photos it takes. */
interface Saving {
  key: string;
  /** Null: every photo of `checklistId`. */
  ids: readonly string[] | null;
  checklistId?: string;
}

/** A single photo's decision, which waits its turn; any other starts only when nothing is saving. */
const isOnePhoto = (key: string) => key.startsWith("approve:") || key.startsWith("reject:");

const STATE_WORD = { live: "Live now", waiting: "Waiting" } as const;
const SIDE_WORD = { front: "Front", back: "Back" } as const;

const BACKGROUND = "The rest are finishing in the background.";

/** Said with a notice that offers Undo, never shown: the button is some way off by keyboard, and it goes. */
const UNDO_HOW = "Press Ctrl+Z or Command+Z to undo.";

function batches<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += MAX_REVIEW_PHOTOS_PER_CALL) {
    out.push(items.slice(i, i + MAX_REVIEW_PHOTOS_PER_CALL));
  }
  return out;
}

const photos = (n: number) => `${n} ${n === 1 ? "photo" : "photos"}`;
const say = (...lines: (string | false)[]) => lines.filter(Boolean).join(" ");

function approvedWords({ approved, dropped, skipped, more }: Record<"approved" | "dropped" | "skipped", number> & { more?: boolean }) {
  return (
    say(
      approved > 0 && `Approved ${photos(approved)}.`,
      dropped > 0 && `${dropped} not added: the side already has a photo, or this one can't be used any more.`,
      skipped > 0 && `${skipped} already dealt with.`,
      more === true && BACKGROUND,
    ) || "Nothing left to approve."
  );
}

function rejectedWords({ rejected, skipped, more }: { rejected: number; skipped: number; more?: boolean }) {
  return (
    say(
      rejected > 0 && `Rejected ${photos(rejected)}.`,
      skipped > 0 && `${skipped} already dealt with.`,
      more === true && BACKGROUND,
    ) || "Nothing left to reject."
  );
}

function restoredWords({ restored, sideTaken, expired, more }: { restored: number; sideTaken: number; expired: number; more?: boolean }) {
  return (
    say(
      restored > 0 && `Put back ${photos(restored)}.`,
      sideTaken > 0 && `${sideTaken} stayed off: that side has a new photo.`,
      expired > 0 && `${expired} can't be put back any more.`,
      more === true && BACKGROUND,
    ) || "Nothing to put back."
  );
}

/** "12 live, 3 waiting". */
function countWords({ liveCount, waitingCount, more }: ChecklistRow): string {
  return `${liveCount} live, ${waitingCount} waiting${more ? ", and more" : ""}`;
}

function titleOf(refs: Pick<ChecklistRow, "set" | "variant">): string {
  return checklistTitle(refs) || "Checklist not in the catalog";
}

interface Listing {
  rows: ChecklistRow[];
  next: ListPage["next"];
  /** Which read this was, in the order asked (`reload` answers the number). */
  asked: number;
}

/**
 * After a whole-checklist pass that is finishing in the background: look at
 * that checklist until two looks agree (or nothing is left), then `reload`.
 */
function useSettle(reload: () => void) {
  const convex = useConvex();
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    const waiting = timers.current;
    return () => {
      gone.current = true;
      waiting.forEach(clearTimeout);
    };
  }, []);

  const settle = (checklistId: Id<"selectorOptions">, before = "", looks = 1) => {
    if (gone.current) return;
    clearTimeout(timers.current.get(checklistId));
    timers.current.set(
      checklistId,
      setTimeout(() => {
        void convex.query(api.catalogPhotos.reviewChecklist, { checklistId }).then((row) => {
          if (gone.current) return;
          const now = row ? countWords(row) : "";
          // `more` is a capped count, which can read the same while rows still go.
          const still = !row || (!row.more && (now === before || row.liveCount + row.waitingCount === 0));
          if (still || looks >= SETTLE_LOOKS) reload();
          else settle(checklistId, now, looks + 1);
        }, reload);
      }, SETTLE_MS),
    );
  };
  return settle;
}

/**
 * For a button that goes once its work is done: the keyboard moves to the
 * section around it rather than falling to the page.
 */
function useKeepFocusInSection() {
  return useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (document.activeElement === button) button.closest("section")?.focus({ preventScroll: true });
    };
  }, []);
}

/** The checklists with photos to review, read on demand: `reload` after anything that changes a count. */
function useChecklists() {
  const convex = useConvex();
  const [listing, setListing] = useState<Listing>();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const pages = useRef(1);
  const latest = useRef(0);

  /** Every page already on screen; a page that came back with none to show is read past. */
  const read = async (): Promise<Omit<Listing, "asked">> => {
    const rows: ChecklistRow[] = [];
    let after: ListPage["next"] = null;
    for (let done = 0; done < pages.current || rows.length === 0; done++) {
      const page: ListPage = await convex.query(api.catalogPhotos.reviewChecklists, after ? { after } : {});
      rows.push(...page.checklists);
      after = page.next;
      if (!after) break;
    }
    return { rows, next: after };
  };

  // Only the newest read lands: an older one answering late would put stale counts back.
  // Answers the number of the read it asked for.
  const reload = () => {
    const mine = ++latest.current;
    void read().then(
      (result) => {
        if (mine !== latest.current) return;
        setListing({ ...result, asked: mine });
        setFailed(false);
        setLoading(false);
      },
      () => {
        if (mine !== latest.current) return;
        setFailed(true);
        setLoading(false);
      },
    );
    return mine;
  };

  const first = useEffectEvent(reload);
  useEffect(() => {
    first();
  }, []);

  const more = () => {
    if (loading) return;
    pages.current += 1;
    setLoading(true);
    reload();
  };
  return { listing, failed, loading, reload, more };
}

/**
 * The open checklist's line: the list's, or read by id when the list does not
 * hold it (a direct link, or one just emptied), again after each `listing`.
 */
function useOpenChecklist(checklistId: string | null, listing: Listing | undefined): ChecklistRow | undefined {
  const convex = useConvex();
  const [read, setRead] = useState<ChecklistRow | null>(null);
  const listed = listing?.rows.find((row) => row.checklistId === checklistId);
  const wanted = listing && !listed ? checklistId : null;
  useEffect(() => {
    if (!wanted) return;
    let stale = false;
    void convex.query(api.catalogPhotos.reviewChecklist, { checklistId: wanted }).then(
      (row) => {
        if (!stale) setRead(row);
      },
      // The photos still show; only the heading's sport and counts are missing.
      () => {},
    );
    return () => {
      stale = true;
    };
  }, [convex, wanted, listing]);
  return listed ?? (read && read.checklistId === checklistId ? read : undefined);
}

export default function ScanPhotoQueue({
  openId,
  onOpen,
  onMoveOn,
  onBack,
  listRef,
}: {
  openId: string | null;
  onOpen: (checklistId: string) => void;
  /** Opens a checklist in the finished one's place. */
  onMoveOn: (checklistId: string) => void;
  onBack: () => void;
  /** The list pane: the page sends the keyboard here when a checklist closes. */
  listRef: Ref<HTMLElement>;
}) {
  const { listing, failed, loading, reload, more } = useChecklists();
  const line = useStatusLine();
  useFloatingClearance(line.notice !== null);
  const notice = line.notice?.undo
    ? { ...line.notice, announce: `${line.notice.announce ?? line.notice.message} ${UNDO_HOW}` }
    : line.notice;
  const listButtonRef = useKeepFocusInSection();

  const approve = useMutation(api.catalogPhotos.approvePhotos);
  const reject = useMutation(api.catalogPhotos.rejectPhotos);
  const undoReject = useMutation(api.catalogPhotos.undoRejectPhotos);
  const approveChecklist = useMutation(api.catalogPhotos.approveChecklist);
  const rejectChecklist = useMutation(api.catalogPhotos.rejectChecklist);
  const undoRejectChecklist = useMutation(api.catalogPhotos.undoRejectChecklist);

  const settle = useSettle(reload);
  // One save at a time, in the order asked. The refs answer a second press in
  // the same tick; the state draws it.
  const turn = useRef<Promise<unknown>>(Promise.resolve());
  const held = useRef(new Set<Saving>());
  const [saving, setSaving] = useState<readonly Saving[]>([]);
  /** Null when refused: that photo is already in hand, or a bulk press found something saving. */
  const send = <T,>(entry: Saving, job: () => Promise<T>): Promise<T> | null => {
    const one = isOnePhoto(entry.key);
    if (one ? [...held.current].some((other) => other.ids?.includes(entry.ids![0])) : held.current.size > 0) return null;
    held.current.add(entry);
    setSaving((list) => [...list, entry]);
    const run = turn.current.then(job).finally(() => {
      held.current.delete(entry);
      setSaving((list) => list.filter((other) => other !== entry));
      reload();
    });
    turn.current = run.catch(() => {});
    return run;
  };

  const approvePhotos = async (ids: Id<"catalogCardPhotos">[], key: string): Promise<boolean> => {
    if (ids.length === 0) return false;
    const sending = send({ key, ids }, async () => {
      const ticket = line.beginWrite();
      const tally = { approved: 0, dropped: 0, skipped: 0 };
      let sent = 0;
      try {
        for (const photoIds of batches(ids)) {
          const out = await approve({ photoIds });
          sent += photoIds.length;
          tally.approved += out.approved;
          tally.dropped += out.dropped;
          tally.skipped += out.skipped;
        }
        ticket.done(approvedWords(tally));
        return true;
      } catch (error) {
        const why = `Couldn't approve. ${writeErrorMessage(error)}`;
        if (sent > 0) ticket.done(`${approvedWords(tally)} ${why}`);
        else ticket.refused(why);
        return false;
      }
    });
    return (await sending) ?? false;
  };

  const putBack = async (ids: Id<"catalogCardPhotos">[]) => {
    const tally = { restored: 0, sideTaken: 0, expired: 0 };
    try {
      for (const photoIds of batches(ids)) {
        const out = await undoReject({ photoIds });
        tally.restored += out.restored;
        tally.sideTaken += out.sideTaken;
        tally.expired += out.expired;
      }
      line.notify(restoredWords(tally));
    } finally {
      reload();
    }
  };

  const rejectPhotos = async (ids: Id<"catalogCardPhotos">[], key: string): Promise<boolean> => {
    if (ids.length === 0) return false;
    const sending = send({ key, ids }, async () => {
      const ticket = line.beginWrite();
      const rejected: Id<"catalogCardPhotos">[] = [];
      let skipped = 0;
      const done = (words: string) =>
        ticket.done(words, rejected.length > 0 ? () => putBack(rejected) : undefined);
      try {
        for (const photoIds of batches(ids)) {
          const out = await reject({ photoIds });
          rejected.push(...out.rejected);
          skipped += out.skipped;
        }
        done(rejectedWords({ rejected: rejected.length, skipped }));
        return true;
      } catch (error) {
        const why = `Couldn't reject. ${writeErrorMessage(error)}`;
        if (rejected.length > 0) done(`${rejectedWords({ rejected: rejected.length, skipped })} ${why}`);
        else ticket.refused(why);
        return false;
      }
    });
    return (await sending) ?? false;
  };

  const approveAll = async (checklistId: Id<"selectorOptions">): Promise<boolean> => {
    const sending = send({ key: "approve-all", ids: null, checklistId }, async () => {
      const ticket = line.beginWrite();
      try {
        const out = await approveChecklist({ checklistId });
        ticket.done(approvedWords({ ...out, skipped: 0 }));
        if (out.more) settle(checklistId);
        return true;
      } catch (error) {
        ticket.refused(`Couldn't approve. ${writeErrorMessage(error)}`);
        return false;
      }
    });
    return (await sending) ?? false;
  };

  /** Null once rejected; else why not, for the confirm dialog to say. */
  const rejectAll = async (checklistId: Id<"selectorOptions">): Promise<string | null> => {
    const sending = send({ key: "reject-all", ids: null, checklistId }, async () => {
      const ticket = line.beginWrite();
      try {
        const out = await rejectChecklist({ checklistId });
        const undo = async () => {
          try {
            const back = await undoRejectChecklist({ checklistId, rejectedAt: out.rejectedAt });
            line.notify(restoredWords({ ...back, expired: 0 }));
            if (back.more) settle(checklistId);
          } finally {
            reload();
          }
        };
        ticket.done(
          rejectedWords({ rejected: out.rejected, skipped: 0, more: out.more }),
          out.rejected > 0 || out.more ? undo : undefined,
        );
        if (out.more) settle(checklistId);
        return null;
      } catch (error) {
        ticket.refusedElsewhere();
        return `Couldn't reject. ${writeErrorMessage(error)}`;
      }
    });
    return sending ?? "Still saving.";
  };

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "z") return;
    if (document.querySelector('[role="dialog"]') || isEditableTarget(event.target)) return;
    event.preventDefault();
    line.undoLast();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const openRow = useOpenChecklist(openId, listing);
  // Every page read so far, not only each page by itself.
  const rows = waitingFirst(listing?.rows ?? []);

  // The checklists above the open one when it was opened: the next one is the
  // first after it that isn't one of those. It may have moved, or gone.
  const [above, setAbove] = useState<{ of: string; ids: string[] } | null>(null);
  if (openId && listing && above?.of !== openId) {
    const at = rows.findIndex((row) => row.checklistId === openId);
    setAbove({ of: openId, ids: rows.slice(0, Math.max(at, 0)).map((row) => row.checklistId) });
  } else if (!openId && above) setAbove(null);
  const others = rows.filter((row) => row.checklistId !== openId);
  // The checklists emptied in this visit, each with the read asked as it did. The
  // list may still hold one until that read, or a later one, lands.
  const [finished, setFinished] = useState<ReadonlyMap<string, number>>(new Map());
  const unfinished = others.filter((row) => (finished.get(row.checklistId) ?? 0) <= (listing?.asked ?? 0));
  const nextId =
    above && above.of === openId
      ? unfinished.find((row) => !above.ids.includes(row.checklistId))?.checklistId
      : undefined;
  // A checklist finished here moves on by itself, round to those above once none is below.
  const onwardId =
    above && above.of === openId
      ? (unfinished.find((row) => !above.ids.includes(row.checklistId)) ?? unfinished[0])?.checklistId
      : undefined;
  // The checklist just opened by itself, until its review is up.
  const [movedTo, setMovedTo] = useState<string | null>(null);
  // Said when one opens by itself and the keyboard stays where it was; only for that checklist.
  const [opened, setOpened] = useState<{ of: string; words: string } | null>(null);
  if (opened && opened.of !== openId) setOpened(null);
  return (
    <>
      <div className="grid gap-6 lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
        <section ref={listRef} tabIndex={-1} aria-label="Checklists" className="min-w-0 space-y-2 rounded-md focus-outline">
          {failed && (
            <div className="flex flex-col items-start gap-2">
              <p role="alert" className="text-sm text-notice-danger-ink">
                {listing ? "Couldn't refresh the list." : "Couldn't load the photos."}
              </p>
              <NeonButton
                ref={listButtonRef}
                type="button"
                variant="secondary"
                outline
                className="max-sm:min-h-11"
                onClick={() => reload()}
              >
                Try again
              </NeonButton>
            </div>
          )}
          {!listing ? (
            !failed && (
              <p role="status" className="text-sm text-ink-3">
                Loading checklists…
              </p>
            )
          ) : rows.length === 0 ? (
            <p className="text-sm text-ink-3">No shared photos to review. Nice.</p>
          ) : (
            <>
              <ul aria-label="Checklists to review" className="space-y-1.5">
                {rows.map((row) => {
                  const open = openId === row.checklistId;
                  return (
                    <li key={row.checklistId}>
                      <button
                        ref={listButtonRef}
                        type="button"
                        aria-current={open ? "true" : undefined}
                        onClick={() => onOpen(row.checklistId)}
                        className={`w-full min-w-0 rounded-md border px-3 py-2 text-left [overflow-wrap:anywhere] focus-outline ${
                          open ? "border-selection bg-raised" : "border-rule-strong hover:border-neon-blue"
                        }`}
                      >
                        <span className="block text-sm text-ink">{titleOf(row)} </span>
                        {row.set?.sport && <span className="block text-xs text-ink-3">{row.set.sport.name} </span>}
                        <span className="block text-xs text-ink-2">{countWords(row)}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {listing.next && (
                <NeonButton
                  ref={listButtonRef}
                  type="button"
                  variant="secondary"
                  outline
                  className="max-sm:min-h-11"
                  aria-disabled={loading || undefined}
                  onClick={more}
                >
                  {loading ? "Loading more…" : "Show more checklists"}
                </NeonButton>
              )}
            </>
          )}
        </section>

        <section aria-label="Review" className="min-w-0">
          {/* Floats at the foot of the page; here in the tab order so Undo is a few Shift+Tabs back. */}
          <NoticeLine notice={notice} onUndo={line.undo} onDismiss={line.dismiss} floating />
          {/* Always here, outside the keyed review, so what it is given is announced. */}
          <p role="status" className="sr-only">
            {opened?.words}
          </p>
          {openId ? (
            <Sentry.ErrorBoundary key={openId} fallback={({ resetError }) => <LoadFailed onRetry={resetError} />}>
              <ChecklistPhotos
                checklistId={openId as Id<"selectorOptions">}
                row={openRow}
                saving={saving}
                onApprove={approvePhotos}
                onReject={rejectPhotos}
                onApproveAll={approveAll}
                onRejectAll={rejectAll}
                onEmptied={() => {
                  const asked = reload();
                  setFinished((before) => new Map(before).set(openId, asked));
                }}
                onNext={nextId ? () => onOpen(nextId) : undefined}
                onMoveOn={
                  onwardId
                    ? () => {
                        setMovedTo(onwardId);
                        onMoveOn(onwardId);
                      }
                    : undefined
                }
                listPending={!listing && !failed}
                movedOn={movedTo === openId}
                onArrived={(unfocused) => {
                  setMovedTo(null);
                  if (unfocused !== null) setOpened({ of: openId, words: `Opened ${unfocused}.` });
                }}
                onBack={onBack}
              />
            </Sentry.ErrorBoundary>
          ) : (
            <p className="text-sm text-ink-3">Pick a checklist to review its photos.</p>
          )}
        </section>
      </div>
    </>
  );
}

function LoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-3">
      <p role="alert" className="text-sm text-notice-danger-ink">
        Couldn&apos;t load these photos.
      </p>
      <NeonButton type="button" variant="secondary" outline className="max-sm:min-h-11" onClick={onRetry}>
        Try again
      </NeonButton>
    </div>
  );
}

/** One copy's photos together, front first, the copies in `order`. */
function pairsOf(list: readonly Photo[], order: readonly string[]): Photo[][] {
  const pairs = new Map<string, Photo[]>();
  for (const photo of list) pairs.set(photo.pairKey, [...(pairs.get(photo.pairKey) ?? []), photo]);
  return [...pairs]
    .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
    .map(([, pair]) => pair.sort((a, b) => (a.side === b.side ? 0 : a.side === "front" ? -1 : 1)));
}

/**
 * Each copy's words ("#13 Elly De La Cruz"), by `pairKey`, for its heading and
 * its photos' pictures and controls. Two copies of one card read the same, so
 * those say which of the two they are.
 */
function copyWords(pairs: readonly Photo[][]): Map<string, string> {
  const total = new Map<string, number>();
  for (const [first] of pairs) total.set(cardName(first.card), (total.get(cardName(first.card)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return new Map(
    pairs.map(([first]) => {
      const who = cardName(first.card);
      const nth = (seen.get(who) ?? 0) + 1;
      seen.set(who, nth);
      const of = total.get(who) ?? 1;
      return [first.pairKey, of > 1 ? `${who} (${nth} of ${of})` : who];
    }),
  );
}

/**
 * The question before a whole checklist is rejected. Its numbers are read as it
 * opens, so it never says the list's older ones.
 */
function RejectAllConfirm({
  checklistId,
  title,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  checklistId: Id<"selectorOptions">;
  title: string | null;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const convex = useConvex();
  const [counts, setCounts] = useState<ChecklistRow | null>(null);
  useEffect(() => {
    let stale = false;
    void convex.query(api.catalogPhotos.reviewChecklist, { checklistId }).then(
      (row) => {
        if (!stale) setCounts(row);
      },
      // The question still stands, without numbers.
      () => {},
    );
    return () => {
      stale = true;
    };
  }, [convex, checklistId]);
  return (
    <ConfirmDialog
      title="Reject every photo in this checklist?"
      description={[
        "Live photos come down and waiting ones never go up.",
        title && `${title}${counts ? `: ${countWords(counts)}` : ""}.`,
      ]
        .filter(Boolean)
        .join(" ")}
      confirmLabel="Yes, reject all"
      busyLabel="Rejecting…"
      busy={busy}
      error={error}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

function ChecklistPhotos({
  checklistId,
  row,
  saving,
  onApprove,
  onReject,
  onApproveAll,
  onRejectAll,
  onEmptied,
  onNext,
  onMoveOn,
  listPending,
  movedOn,
  onArrived,
  onBack,
}: {
  checklistId: Id<"selectorOptions">;
  /** This checklist's line (title, sport and counts), once known. */
  row: ChecklistRow | undefined;
  /** The decisions being saved or waiting their turn, the one saving first. */
  saving: readonly Saving[];
  onApprove: (ids: Id<"catalogCardPhotos">[], key: string) => Promise<boolean>;
  onReject: (ids: Id<"catalogCardPhotos">[], key: string) => Promise<boolean>;
  onApproveAll: (checklistId: Id<"selectorOptions">) => Promise<boolean>;
  onRejectAll: (checklistId: Id<"selectorOptions">) => Promise<string | null>;
  onEmptied: () => void;
  /** Opens the checklist after this one; absent when there is none. */
  onNext: (() => void) | undefined;
  /** Opens the next checklist in this one's place; absent when no other is listed. */
  onMoveOn: (() => void) | undefined;
  /** The checklist list hasn't answered yet. */
  listPending: boolean;
  /** This one was opened by itself, from a finished checklist. */
  movedOn: boolean;
  /** Given its title when it opened by itself and left the keyboard where it was, else null. */
  onArrived: (unfocused: string | null) => void;
  onBack: () => void;
}) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.catalogPhotos.reviewPhotos,
    { checklistId },
    { initialNumItems: PHOTO_PAGE },
  );
  const [wanted, setWanted] = useState(PHOTO_PAGE);
  const exhausted = status === "Exhausted";
  const filling = !exhausted && (status !== "CanLoadMore" || results.length < wanted);
  useEffect(() => {
    if (status === "CanLoadMore" && results.length < wanted) loadMore(PHOTO_PAGE);
  }, [status, results.length, wanted, loadMore]);

  // Each copy keeps the place it first had: deciding its front must not send its back down the page.
  const [order, setOrder] = useState<string[]>([]);
  const fresh = results.filter((p) => !order.includes(p.pairKey)).map((p) => p.pairKey);
  if (fresh.length > 0) setOrder([...order, ...new Set(fresh)]);
  const pairs = pairsOf(results, order);
  const ordered = pairs.flat();
  const words = copyWords(pairs);
  const empty = exhausted && ordered.length === 0;

  const emptied = useEffectEvent(onEmptied);
  useEffect(() => {
    if (empty) emptied();
  }, [empty]);

  // Seen with photos here and now empty: the next checklist opens by itself. One
  // already empty when opened (an old link, a stale row) stays, so two never bounce.
  const finished = empty && order.length > 0;
  const leaving = finished && onMoveOn !== undefined;
  const moveOn = useEffectEvent(() => onMoveOn?.());
  useEffect(() => {
    if (leaving) moveOn();
  }, [leaving]);

  // The name outlives the last photo and the list's line, so an emptied checklist still says what it was.
  const named = row ? titleOf(row) : ordered[0] ? titleOf(ordered[0].card) : null;
  const [title, setTitle] = useState(named);
  if (named !== null && named !== title) setTitle(named);

  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const selected = ordered.filter((p) => picked.has(p.photoId)).map((p) => p.photoId);
  const all = ordered.length > 0 && selected.length === ordered.length;
  const selectAll = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = selected.length > 0 && !all;
  });

  const heading = useRef<HTMLHeadingElement>(null);
  const arrive = useEffectEvent(() => {
    const active = document.activeElement;
    // Opened by itself: a keyboard that has gone off to something else stays there,
    // and the title is said instead. Not once the heading has it, so it is never read twice.
    let unfocused: string | null = null;
    if (!movedOn || !active || active === document.body) heading.current?.focus();
    else if (active !== heading.current) unfocused = title;
    onArrived(unfocused);
  });
  useEffect(() => arrive(), []);

  // Where the keyboard goes once the photos just decided have left the list:
  // "Select all shown" after several (or after a reject, so Undo is close
  // behind it), else the next photo's box.
  const region = useRef<HTMLDivElement>(null);
  const boxes = useRef(new Map<string, HTMLInputElement>());
  const owed = useRef<{ ids: Set<string>; after: string[]; toSelectAll: boolean; from: Element | null } | null>(null);
  useEffect(() => {
    const due = owed.current;
    if (!due || ordered.some((p) => due.ids.has(p.photoId))) return;
    if (ordered.length === 0 && !exhausted) return;
    owed.current = null;
    const active = document.activeElement;
    // Gone off to something else meanwhile, another photo included: leave the keyboard there.
    const left = !active || active === document.body || !active.isConnected;
    if (!left && active !== due.from && active !== region.current) return;
    const next = ordered.find((p) => due.after.includes(p.photoId)) ?? ordered[ordered.length - 1];
    // About to move on: the new heading takes the keyboard, so this one is not read first.
    if (!next) {
      if (!leaving) heading.current?.focus();
    } else if (due.toSelectAll) selectAll.current?.focus();
    else boxes.current.get(next.photoId)?.focus();
  });

  const off = saving.length > 0;
  // A whole checklist is decided only once its photos are on screen: one opened by
  // itself puts these buttons where the last one's were pressed.
  const unseen = ordered.length === 0;
  const allOff = off || unseen;
  const busy = saving[0]?.key ?? null;
  const queued = new Set(saving.map((entry) => entry.key));
  /** This photo is being decided, or is about to be. */
  const inHand = (id: string) =>
    saving.some((entry) => (entry.ids ? entry.ids.includes(id) : entry.checklistId === checklistId));

  const decide = async (
    decision: (ids: Id<"catalogCardPhotos">[], key: string) => Promise<boolean>,
    ids: Id<"catalogCardPhotos">[],
    key: string,
    toSelectAll: boolean,
  ) => {
    if (ids.length === 0 || (isOnePhoto(key) ? inHand(ids[0]) : off)) return;
    const at = ordered.findIndex((p) => p.photoId === ids[0]);
    const due = {
      ids: new Set<string>(ids),
      after: ordered.slice(at + 1).map((p) => p.photoId),
      toSelectAll,
      from: document.activeElement,
    };
    owed.current = due;
    if (!(await decision(ids, key))) {
      // A later press owns the keyboard now.
      if (owed.current === due) owed.current = null;
      return;
    }
    // Decided photos leave the selection, so one that Undo brings back comes back unselected.
    const gone = new Set<string>(ids);
    setPicked((before) => new Set([...before].filter((id) => !gone.has(id))));
  };

  const [asking, setAsking] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  // Bumped once a whole checklist is decided: the heading takes the keyboard (after a reject's
  // dialog has handed it back), unless about to move on, as above.
  const [decidedAll, setDecidedAll] = useState(0);
  const holdHeading = useEffectEvent(() => {
    if (!leaving) heading.current?.focus();
  });
  useEffect(() => {
    if (decidedAll) holdHeading();
  }, [decidedAll]);

  // How many photos were listed at the last press of "Show more photos".
  const [shownBefore, setShownBefore] = useState<number | null>(null);
  const arrived = shownBefore === null || filling ? null : Math.max(0, results.length - shownBefore);
  const moreRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (document.activeElement === button) region.current?.focus({ preventScroll: true });
    };
  }, []);

  const stateId = useId();

  // Every page in: the photos are the count. Else the list's, which may be capped.
  const listed = row ? row.liveCount + row.waitingCount : 0;
  const total = exhausted
    ? String(ordered.length)
    : row
      ? `${Math.max(listed, ordered.length)}${row.more ? "+" : ""}`
      : null;
  const inAll = total && total !== "0" ? ` (${total})` : "";

  return (
    <div ref={region} tabIndex={-1} role="group" aria-label="Photo review" className="space-y-4 rounded-md focus-outline">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="min-w-0 sm:flex-1">
          <h3 ref={heading} tabIndex={-1} className="text-lg font-semibold text-ink wrap-anywhere focus:outline-none">
            {title ?? "Photos"}
          </h3>
          <p className="text-sm text-ink-3 empty:hidden">
            {[row?.set?.sport?.name, row && countWords(row)].filter(Boolean).join(", ")}
          </p>
        </div>
        {!empty && (
          <div className="flex flex-wrap gap-2 sm:shrink-0 sm:flex-nowrap">
            <NeonButton
              type="button"
              variant="primary"
              className="max-sm:min-h-11"
              aria-disabled={allOff || undefined}
              onClick={() =>
                !allOff &&
                void onApproveAll(checklistId).then((approved) => {
                  // The buttons go once the list empties; a keyboard that has moved off stays put.
                  const active = document.activeElement;
                  const here = !active || active === document.body || region.current?.contains(active);
                  if (approved && here) setDecidedAll((n) => n + 1);
                })
              }
            >
              {busy === "approve-all" ? "Approving…" : `Approve all${inAll}`}
            </NeonButton>
            <NeonButton
              type="button"
              variant="negative"
              outline
              className="max-sm:min-h-11"
              aria-disabled={allOff || undefined}
              onClick={() => {
                if (allOff) return;
                setRefusal(null);
                setAsking(true);
              }}
            >
              {`Reject all${inAll}`}
            </NeonButton>
          </div>
        )}
      </div>

      {asking && (
        <RejectAllConfirm
          checklistId={checklistId}
          title={title}
          busy={busy === "reject-all"}
          error={refusal}
          onCancel={() => setAsking(false)}
          onConfirm={() =>
            void onRejectAll(checklistId).then((why) => {
              if (why !== null) return setRefusal(why);
              setAsking(false);
              setDecidedAll((n) => n + 1);
            })
          }
        />
      )}

      {/* Nothing while the next one is on its way, or may be: no box to flash by. */}
      {leaving || (finished && listPending) ? null : empty ? (
        <div className="flex flex-col items-start gap-3 rounded-md border border-dashed border-rule-strong p-4">
          <p className="text-sm text-ink-2">Nothing left to review here. Nice.</p>
          <div className="flex flex-wrap gap-2">
            {onNext && (
              <NeonButton type="button" variant="primary" className="max-sm:min-h-11" onClick={onNext}>
                Next checklist
              </NeonButton>
            )}
            <NeonButton type="button" variant="secondary" outline className="max-sm:min-h-11" onClick={onBack}>
              Back to the list
            </NeonButton>
          </div>
        </div>
      ) : ordered.length === 0 ? (
        <p role="status" className="text-sm text-ink-3">
          Loading photos…
        </p>
      ) : (
        <>
          <div
            role="group"
            aria-label="Selected photos"
            // Not stuck on a very short screen (400% zoom), where it and the header would hide the photos.
            className="[@media(min-height:30rem)]:sticky top-[var(--nb-header-h,0px)] z-[5] flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-rule bg-raised px-3 py-2 shadow-offset"
          >
            <Checkbox
              ref={selectAll}
              checked={all}
              onChange={() => setPicked(all ? new Set() : new Set(ordered.map((p) => p.photoId)))}
              className="max-sm:[&_label]:min-h-11"
            >
              <span className="text-sm text-ink">Select all shown</span>
            </Checkbox>
            <div className="flex flex-wrap gap-2">
              <NeonButton
                type="button"
                variant="primary"
                outline
                className="max-sm:min-h-11"
                aria-disabled={off || selected.length === 0 || undefined}
                onClick={() => void decide(onApprove, selected, "approve-selected", true)}
              >
                {busy === "approve-selected"
                  ? "Approving…"
                  : `Approve selected${selected.length ? ` (${selected.length})` : ""}`}
              </NeonButton>
              <NeonButton
                type="button"
                variant="negative"
                outline
                className="max-sm:min-h-11"
                aria-disabled={off || selected.length === 0 || undefined}
                onClick={() => void decide(onReject, selected, "reject-selected", true)}
              >
                {busy === "reject-selected"
                  ? "Rejecting…"
                  : `Reject selected${selected.length ? ` (${selected.length})` : ""}`}
              </NeonButton>
            </div>
          </div>

          {/* ph-no-capture: session recordings never hold other collectors' photo links. */}
          <ul
            aria-label="Photos to review"
            className="ph-no-capture grid grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] gap-4 [&_a]:scroll-mt-32 [&_button]:scroll-mt-32 [&_input]:scroll-mt-32"
          >
            {pairs.map((pair) => {
              const card = pair[0].card;
              const who = words.get(pair[0].pairKey) ?? "";
              return (
                <li key={pair[0].pairKey} className="min-w-0 max-w-xl space-y-2 rounded-lg bg-raised p-3 shadow-offset">
                  <div>
                    <h4 className="text-sm font-semibold text-ink wrap-anywhere">{who}</h4>
                    {card.variant && <p className="text-xs text-ink-2 wrap-anywhere">{versionWords(card.variant)}</p>}
                  </div>
                  <ul aria-label={`Photos of ${who}`} className="grid grid-cols-2 items-start gap-3">
                    {pair.map((photo) => {
                      const name = `${photo.side} of ${who}`;
                      const chosen = picked.has(photo.photoId);
                      // A card printed sideways takes the tile's width, so it is as readable as an upright one.
                      const wide = (photo.width ?? 0) > (photo.height ?? 0);
                      const approveKey = `approve:${photo.photoId}`;
                      const rejectKey = `reject:${photo.photoId}`;
                      const approving = queued.has(approveKey);
                      const rejecting = queued.has(rejectKey);
                      const locked = inHand(photo.photoId);
                      const describedBy = `${stateId}-${photo.photoId}`;
                      const takenBy = `${describedBy}-taken`;
                      return (
                        <li key={photo.photoId} className={`flex min-w-0 flex-col gap-2 ${wide ? "col-span-2" : ""}`}>
                          <a
                            href={photo.imageUrl}
                            target="_blank"
                            rel="noreferrer"
                            className={`block w-full overflow-hidden rounded border bg-raised-deep focus-outline ${
                              wide ? "aspect-[7/5]" : "aspect-[5/7]"
                            } ${chosen ? "border-selection ring-2 ring-selection" : "border-rule-strong"}`}
                          >
                            <img
                              src={photo.imageUrl}
                              alt={`${SIDE_WORD[photo.side]}${name.slice(photo.side.length)}`}
                              loading="lazy"
                              className="h-full w-full object-contain text-xs text-ink-3"
                            />
                            <span className="sr-only"> (opens in a new tab)</span>
                          </a>
                          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                            <Checkbox
                              ref={(el: HTMLInputElement | null) => {
                                if (!el) return;
                                boxes.current.set(photo.photoId, el);
                                return () => void boxes.current.delete(photo.photoId);
                              }}
                              aria-label={`Select ${name}`}
                              aria-describedby={photo.sideTaken ? `${describedBy} ${takenBy}` : describedBy}
                              checked={chosen}
                              onChange={() => {
                                const next = new Set(picked);
                                if (!next.delete(photo.photoId)) next.add(photo.photoId);
                                setPicked(next);
                              }}
                              className="max-sm:[&_label]:min-h-11"
                            >
                              <span className="text-sm text-ink">{SIDE_WORD[photo.side]}</span>
                            </Checkbox>
                            <span
                              id={describedBy}
                              className={`rounded-full border px-2 py-0.5 text-xs ${
                                photo.state === "live"
                                  ? "border-neon-green-text text-neon-green-text"
                                  : "border-dashed border-neon-yellow-text text-neon-yellow-text"
                              }`}
                            >
                              {photo.byHand ? "Waiting, added by hand" : STATE_WORD[photo.state]}
                            </span>
                          </div>
                          {photo.sideTaken && (
                            <p
                              id={takenBy}
                              className="self-start rounded-md border border-notice-warn-rule bg-notice-warn-bg px-2 py-0.5 text-xs text-notice-warn-ink"
                            >
                              {SIDE_WORD[photo.side]} already has a photo
                            </p>
                          )}
                          <div className="flex flex-wrap gap-2">
                            <NeonButton
                              type="button"
                              variant="primary"
                              outline
                              className="max-sm:min-h-11"
                              aria-label={`${approving ? "Approving…" : "Approve"} ${name}`}
                              aria-describedby={photo.sideTaken ? takenBy : undefined}
                              aria-disabled={locked || undefined}
                              onClick={() => void decide(onApprove, [photo.photoId], approveKey, false)}
                            >
                              {approving ? "Approving…" : "Approve"}
                            </NeonButton>
                            <NeonButton
                              type="button"
                              variant="negative"
                              outline
                              className="max-sm:min-h-11"
                              aria-label={`${rejecting ? "Rejecting…" : "Reject"} ${name}`}
                              aria-disabled={locked || undefined}
                              onClick={() => void decide(onReject, [photo.photoId], rejectKey, true)}
                            >
                              {rejecting ? "Rejecting…" : "Reject"}
                            </NeonButton>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {!empty && ordered.length > 0 && !exhausted && (
        <NeonButton
          ref={moreRef}
          type="button"
          variant="secondary"
          outline
          className="max-sm:min-h-11"
          aria-disabled={filling || undefined}
          aria-busy={filling || undefined}
          onClick={() => {
            if (filling) return;
            setShownBefore(results.length);
            setWanted(results.length + PHOTO_PAGE);
          }}
        >
          {filling ? "Loading more…" : "Show more photos"}
        </NeonButton>
      )}
      {/* There from the first press, so what it then says is announced. */}
      {shownBefore !== null && (
        <p role="status" className="sr-only">
          {arrived === null ? "" : arrived === 0 ? "No more photos." : `${photos(arrived)} added.`}
        </p>
      )}
    </div>
  );
}
