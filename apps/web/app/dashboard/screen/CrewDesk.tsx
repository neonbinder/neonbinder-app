import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import NeonButton from "@/components/modules/NeonButton";
import AlsoReportedTag from "@/app/admin/card-requests/AlsoReportedTag";
import UnreadTag from "@/app/admin/card-requests/UnreadTag";
import { statusPill } from "@/app/requests/statusPill";
import { syncReportWhen } from "@/app/admin/card-requests/syncReportCopy";
import { MARKETPLACES } from "../dash-labels";
import { MarketBadge, RAIL_PANEL, RailHeading } from "./bits";
import {
  ADMIN_REQUESTS_HREF,
  adminAskHref,
  ASK_KIND_LABEL,
  askShow,
  askThreadHref,
  MY_REQUESTS_HREF,
  useCrew,
  WAITING_SHOWN,
  type CrewAsk,
} from "./crew";

/** How long "Withdrew the report on …" stays up. */
export const WITHDREW_SHOWN_MS = 5000;

/**
 * NEO-536 — right under Sync status: what is open with the crew. Stats and
 * actions only (Jason, 2026-11-13: the dashboard shows "only helpful stats
 * and actions the user must take"; nothing closed, no explaining).
 *
 * - "With our crew": the collector's open card requests, set requests and
 *   sync reports, one line each, and any request (closed ones too) with a
 *   crew reply not yet opened ("New reply", with what the crew wrote), and a
 *   fixed report waiting on a sync. Every row opens its thread on Requests;
 *   a report can be withdrawn here until the crew has written on it. Past the
 *   few named, "N more" opens Requests.
 * - "From collectors" (an admin only): every collector's open asks, ones with
 *   a message not yet opened first ("New message") and then oldest first,
 *   each a link into its review on Collector Requests.
 *
 * An admin with asks of their own sees both, side by side from `lg`. Nothing
 * open on either side: no panels, only the (empty) line that says what a
 * withdraw did, mounted from the start so it is announced. That line clears
 * itself after `WITHDREW_SHOWN_MS`, or as the next withdraw starts, so it
 * never reads as news it no longer is. No crew at all (the demo): nothing
 * drawn.
 */
export default function CrewDesk() {
  const crew = useCrew();
  const desk = crew?.desk;
  // Each withdraw's line carries its own id (a counter that only goes up), so
  // a timer is matched to its line by id, never by words: two withdraws can
  // say exactly the same thing.
  const [withdrew, setWithdrew] = useState<{ id: number; text: string } | null>(null);
  const lastWithdrewId = useRef(0);
  // The withdrawn report's id until the read has dropped its row; then the
  // keyboard moves (`focusAfterWithdraw`).
  const landing = useRef<string | null>(null);
  useEffect(() => {
    const gone = landing.current;
    if (!gone || !desk || desk.mine.some((a) => a.id === gone)) return;
    landing.current = null;
    focusAfterWithdraw();
  }, [desk, withdrew]);
  useEffect(() => {
    if (!withdrew) return;
    // Takes down its own line only: a newer withdraw's words it raced with stay.
    const { id } = withdrew;
    const timer = setTimeout(() => setWithdrew((prev) => (prev?.id === id ? null : prev)), WITHDREW_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [withdrew]);
  if (!crew) return null;
  const mine = (desk?.mine.length ?? 0) > 0;
  const waiting = (desk?.waiting?.length ?? 0) > 0;
  const panels = !!desk && (mine || waiting);
  // The page spaces its sections with margins (`space-y-*`, zero specificity):
  // with nothing to draw this one takes no room, its own gap included.
  return (
    <div className={panels || withdrew ? "min-w-0" : "mb-0 min-w-0"}>
      {panels && (
        <div className={mine && waiting ? "grid gap-6 lg:grid-cols-2 lg:items-start" : "max-w-2xl"}>
          {mine && (
            <WithOurCrew
              asks={desk!.mine}
              more={desk!.mineMore}
              open={desk!.mineOpen}
              onWithdrawing={() => setWithdrew(null)}
              onWithdrawn={(ask, words) => {
                landing.current = ask.id;
                setWithdrew({ id: ++lastWithdrewId.current, text: `Withdrew the report on ${words}.` });
              }}
            />
          )}
          {waiting && <FromCollectors asks={desk!.waiting!} more={desk!.waitingMore} />}
        </div>
      )}
      <p role="status" className={withdrew ? `${panels ? "mt-3 " : ""}text-sm font-semibold text-neon-green-text` : ""}>
        {withdrew?.text}
      </p>
    </div>
  );
}

const ROW = "flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-1.5";
/** A whole row that opens somewhere: the row's layout, lit under the pointer. */
const ROW_LINK = `${ROW} group -mx-2 rounded-md px-2 hover:bg-list-hover-raised focus-outline`;
/** A link that is only part of a row (a button sits beside it). */
const ROW_LINK_BODY = "flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1";
/** The label inside a `ROW_LINK`: it underlines with the row. */
const ROW_LINK_LABEL =
  "min-w-0 flex-1 text-sm font-semibold text-ink underline-offset-2 [overflow-wrap:anywhere] group-hover:underline";
const MORE_LINK =
  "mt-2 inline-flex min-h-11 items-center rounded-sm text-sm font-semibold text-neon-blue-text underline-offset-2 hover:underline focus-outline sm:min-h-9";

/** "Sync report", then the marketplace pill for a report. */
function AskTags({ ask }: { ask: CrewAsk }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-2">
      <span className="text-xs text-ink-3">{ASK_KIND_LABEL[ask.kind]}</span>
      {ask.platform && <MarketBadge marketplace={ask.platform} />}
    </span>
  );
}

/**
 * After a withdraw the row is gone (and with the last one, the panel): focus
 * goes to the panel's heading, else Sync status's above it, else the
 * dashboard's h1 (made focusable, never a tab stop), never the page.
 */
function focusAfterWithdraw(): void {
  const heading = document.getElementById(MINE_HEADING) ?? document.getElementById("cb-sync-heading");
  if (heading) {
    heading.focus();
    return;
  }
  const h1 = document.querySelector<HTMLElement>("h1");
  if (!h1) return;
  if (!h1.hasAttribute("tabindex")) h1.tabIndex = -1;
  h1.focus();
}

const MINE_HEADING = "cb-crew-mine-heading";

/** Said once a report is withdrawn: its set, and its marketplace when it has one. */
type OnWithdrawn = (ask: CrewAsk, words: string) => void;

interface WithdrawEvents {
  /** A withdraw has started: the last one's line clears. */
  onWithdrawing: () => void;
  onWithdrawn: OnWithdrawn;
}

function WithOurCrew({ asks, more, open, ...events }: { asks: CrewAsk[]; more: number; open: number } & WithdrawEvents) {
  return (
    <section aria-labelledby={MINE_HEADING} className={`${RAIL_PANEL} min-w-0`}>
      <RailHeading id={MINE_HEADING} note={open > 0 ? `${open} open` : undefined}>
        With our crew
      </RailHeading>
      <ul className="divide-y divide-rule">
        {asks.map((ask) => (
          <MyAsk key={ask.id} ask={ask} {...events} />
        ))}
      </ul>
      {more > 0 && (
        <Link to={MY_REQUESTS_HREF} className={MORE_LINK}>
          {more} more in My requests
        </Link>
      )}
    </section>
  );
}

/**
 * One of the collector's asks, a link into its thread on Requests: its name
 * says which ask it is, its kind and when it was asked, so two of one name
 * read apart. Under it, what is new: the crew's words on an unopened reply,
 * and where a fixed report waits. A report is withdrawn right here, until
 * the crew has written on it.
 */
function MyAsk({ ask, onWithdrawing, onWithdrawn }: { ask: CrewAsk } & WithdrawEvents) {
  const crew = useCrew();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const market = ask.platform ? MARKETPLACES[ask.platform].name : null;
  const canWithdraw = ask.kind === "report" && !ask.closed && !ask.crewReplied;
  const news = askHasNews(ask);
  // A closed row says how it closed. An open one with nothing under it says it is waiting on the crew.
  const waitsOnCrew = !ask.closed && !news && ask.lastFrom !== "crew";
  const pill =
    ask.closed || waitsOnCrew
      ? statusPill({ state: ask.closed ? "closed" : "open", resolution: ask.resolution, lastMessageFrom: ask.lastFrom })
      : null;
  async function withdraw() {
    if (!crew || busy) return;
    setBusy(true);
    setError(null);
    onWithdrawing();
    const why = await crew.withdraw(ask.id);
    if (why) {
      setError(why);
      setBusy(false);
    } else {
      // The section says so, and moves the keyboard once the row is gone.
      onWithdrawn(ask, market ? `${ask.label} (${market})` : ask.label);
    }
  }
  return (
    <li>
      <div className={`${ROW} -mx-2 px-2`}>
        {/* The whole row is the link, what is new under it included: "Sync to see it land." opens the thread too. */}
        <Link
          to={askThreadHref(ask.id, askShow(ask))}
          className={`${ROW_LINK_BODY} group min-h-11 rounded-md hover:bg-list-hover-raised focus-outline`}
        >
          <span className={ROW_LINK_LABEL}>{ask.label}</span>
          <AskTags ask={ask} />
          {pill && <span className={`${PILL} ${pill.cls}`}>{pill.word}</span>}
          {ask.unread && <UnreadTag word="New reply" />}
          <span className="sr-only">
            , {ask.closed ? "closed" : "open"} request, asked {syncReportWhen(ask.at)}.
          </span>
          <AskNews ask={ask} />
        </Link>
        {canWithdraw && (
          /* The words on it lead its name (WCAG 2.5.3), busy too: "Withdrawing… report for …". */
          <NeonButton
            variant="negative"
            outline
            size="1"
            className="max-sm:min-h-11"
            aria-disabled={busy || undefined}
            onClick={() => void withdraw()}
          >
            {busy ? "Withdrawing…" : "Withdraw"}
            <span className="sr-only">
              {" "}
              report for {ask.label}
              {market ? ` on ${market}` : ""}
            </span>
          </NeonButton>
        )}
      </div>
      {/* Mounted from the start, so a refusal is announced; empty, it takes no room in the row. */}
      {canWithdraw && (
        <p role="alert" className="w-full text-sm text-neon-pink-text empty:hidden">
          {error}
        </p>
      )}
    </li>
  );
}

/** The status pill, as Requests draws it. */
const PILL = "shrink-0 rounded-full border px-2 py-0.5 text-xs";

/** Whether the crew's last words show on a row: it is unread, or a fixed report waits to sync. */
function showsCrewText(ask: CrewAsk): boolean {
  return ask.crewText !== undefined && (ask.unread === true || ask.awaiting === "syncToSee");
}

/** Whether an ask has anything new to say under its row: the crew's words, or where a fixed report waits. */
function askHasNews(ask: CrewAsk): boolean {
  return showsCrewText(ask) || !!ask.awaiting;
}

/** What is new on an ask: the crew's words, then where a fixed report waits. Inside the row's link. */
function AskNews({ ask }: { ask: CrewAsk }) {
  if (!askHasNews(ask)) return null;
  return (
    <span className="mb-0.5 block w-full basis-full space-y-0.5 text-sm font-normal text-ink-2 [overflow-wrap:anywhere]">
      {ask.awaiting === "stillHeld" ? (
        <span className="block">Still held back after your sync. Reply to tell the crew.</span>
      ) : (
        <>
          {showsCrewText(ask) && <span className="block">Our crew: {ask.crewText}</span>}
          {ask.awaiting === "syncToSee" && <span className="block">Sync to see it land.</span>}
        </>
      )}
    </span>
  );
}

function FromCollectors({ asks, more }: { asks: CrewAsk[]; more: boolean }) {
  const shown = asks.slice(0, WAITING_SHOWN);
  const past = asks.length - shown.length;
  const note = more ? `${asks.length}+ waiting` : `${asks.length} waiting`;
  return (
    <section aria-labelledby="cb-crew-waiting-heading" className={`${RAIL_PANEL} min-w-0`}>
      <RailHeading id="cb-crew-waiting-heading" note={note}>
        From collectors
      </RailHeading>
      <ul className="divide-y divide-rule">
        {shown.map((ask) => (
          <li key={ask.id}>
            <Link to={adminAskHref(ask)} className={ROW_LINK}>
              <span className={ROW_LINK_LABEL}>{ask.label}</span>
              <AskTags ask={ask} />
              <AlsoReportedTag n={ask.alsoReportedBy ?? 0} />
              {ask.unread && <UnreadTag word="New message" />}
              <span className="sr-only"> asked {syncReportWhen(ask.at)}</span>
            </Link>
          </li>
        ))}
      </ul>
      {(past > 0 || more) && (
        <Link to={ADMIN_REQUESTS_HREF} className={MORE_LINK}>
          {past > 0 ? `${more ? `${past}+` : past} more on Collector Requests` : "More on Collector Requests"}
        </Link>
      )}
    </section>
  );
}
