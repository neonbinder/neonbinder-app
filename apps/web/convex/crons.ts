/**
 * Scheduled jobs (NEO-170).
 *
 * Convex discovers crons from this file by name — `convex/crons.ts` with a
 * `cronJobs()` object as the default export — so a job that is not registered
 * here does not run, no matter what else references it.
 *
 * Keep the handlers themselves out of this file. Every entry below points at an
 * internal function that lives with the feature it belongs to, so the code that
 * knows WHY a sweep exists sits next to the code the sweep is cleaning up after,
 * and this file stays a schedule rather than a second place to look for
 * behaviour.
 */

import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

/**
 * Close scanner sessions the user walked away from.
 *
 * `interval` rather than a fixed time of day: this is a timeout, and a timeout
 * checked once a day would mean an abandoned session holding an active-job slot
 * for up to 24 hours. Ten minutes bounds the overshoot past
 * PLACEHOLDER_STREAM_IDLE_MS (30 minutes) at a third of the timeout itself,
 * which is close enough that "about half an hour" stays an honest description,
 * while keeping the sweep to 144 runs a day — and the common run reads one empty
 * index range and stops (see `sweepIdleStreams`).
 *
 * Deliberately NOT tuned to fire more often. The cost of being late is a slot
 * held slightly longer; there is no correctness deadline here, because a
 * collecting job is inert until its owner comes back.
 */
crons.interval(
  "close idle placeholder streams",
  { minutes: 10 },
  internal.placeholderStream.sweepIdleStreams,
  {},
);

/**
 * Detect and self-heal placeholder batches whose progress has stranded.
 *
 * The safety net behind the per-job settle lock (f9eb1da): that lock closes the
 * known counter-race, and this catches any future or unknown drift, a lost
 * scheduled function, or a completion that never landed — the failure that would
 * otherwise leave a batch hung at "5 of 6 processed" forever, unnoticed. See
 * `sweepWedgedBatches` for the integrity check and the alertable PostHog event.
 *
 * `interval`, and fifteen minutes: the detection threshold is thirty (a stalled
 * batch must miss it before this acts), so a tighter cadence would only re-scan
 * the same not-yet-stale jobs. Fifteen bounds the heal latency to about
 * threshold + interval while keeping this to 96 runs a day — and, like the idle
 * sweep above, the common run reads a few empty index ranges and stops, because
 * a healthy deployment has no stale active jobs to inspect.
 */
crons.interval(
  "heal wedged placeholder batches",
  { minutes: 15 },
  internal.placeholderWatchdog.sweepWedgedBatches,
  {},
);

/**
 * NEO-195 — reap checklist candidates whose fetch never finished.
 *
 * Confirm and cancel both clean up after themselves; this covers the run that
 * simply died — closed tab, unhandled throw. Hourly against a one-hour
 * staleness threshold, so a live fetch (~80s at worst) is never touched.
 */
crons.interval(
  "reap abandoned checklist candidates",
  { hours: 1 },
  internal.checklistCandidates.sweepStaleCandidates,
  {},
);

/**
 * NEO-402 — a fetch's stored name answers whose session was neither confirmed
 * nor cancelled. Readers ignore them after a day already; this keeps the
 * table from growing.
 */
crons.interval(
  "reap stale checklist name resolutions",
  { hours: 1 },
  internal.checklistNameResolutions.sweepStaleResolutions,
  {},
);

/**
 * NEO-361 — clear card-request photo uploads that never made it onto a card
 * (a request not sent, or one a send refused) and the hourly upload tickets.
 * Hourly: an orphan is only swept once an hour old, so a tighter cadence
 * would find nothing new, and a run with nothing to do reads two short index
 * ranges and stops. See `sweepPhotoUploads`.
 */
crons.interval(
  "sweep unattached request photos",
  { hours: 1 },
  internal.collectionRequests.sweepPhotoUploads,
  {},
);

/**
 * NEO-377 — delete copy-photo uploads never finished and a removed copy's
 * photos never undone, once an hour old, with their R2 objects. Hourly for
 * the same reason as the request-photo sweep. See `sweepCopyPhotos`.
 * NEO-381 — it then schedules the catalog stock photo sweep
 * (`catalogPhotos.sweepCatalogPhotos`); no cron of its own.
 */
crons.interval(
  "sweep stale copy photos",
  { hours: 1 },
  internal.copyPhotos.sweepCopyPhotos,
  {},
);

/**
 * NEO-401 — recompute each smart binder's stored fits (`collectionBinderFits`)
 * once a day, so a card added to the catalog after the rule was saved reaches
 * the binder's empty slots. Daily at 09:00 UTC (the small hours in the US):
 * the fits are a derived list that only the catalog's growth can age, and the
 * binder screen must never pay for the walk itself (NEO-392). Each pass
 * schedules at most `REFRESH_BATCH` recomputes, spaced out, and hands on to
 * another pass when more are due. See `refreshStaleFits`.
 */
crons.daily(
  "refresh smart binder fits",
  { hourUTC: 9, minuteUTC: 0 },
  internal.binderRules.refreshStaleFits,
  {},
);

/**
 * NEO-370 — read what sold on BuySportsCards and apply it to the collector's
 * box copies, and push the box changes nothing else has pushed yet. Every 15
 * minutes: the poll reads order history across ALL statuses back to a stored
 * cursor, so an order that ships inside the window is still caught. One
 * scheduled `pollOwner` per owner and listing platform (BSC, and eBay since
 * NEO-415 when this deployment is wired to it) with credentials saved and a listing
 * state that lists and is not dormant (NEO-370 Revision 5: a saved sign-in
 * is listing, so pushing and polling go together; nothing while BSC is
 * paused), plus one pass that sets up sign-ins saved before that rule;
 * an owner with nothing new costs one history page. After each owner's poll
 * their listing drain runs when changes are queued (`finishPoll`): the
 * drain's only timed trigger, and what picks up an intake run left without
 * "Done adding photos". See `listingSales.ts`.
 */
crons.interval(
  "poll marketplace sales",
  { minutes: 15 },
  internal.listingSales.pollAll,
  {},
);

/**
 * NEO-410 — re-queue any smart binder whose fits have been pending (rule
 * just saved, recompute scheduled) for more than ten minutes. A recompute
 * that throws retries itself; this catches the one Convex never finished
 * at all, so no binder waits forever. See `requeueStuckFits`.
 */
crons.interval(
  "re-queue stuck smart binder fits",
  { minutes: 10 },
  internal.binderRules.requeueStuckFits,
  {},
);

/**
 * NEO-481 — drop hand photo edit render tickets older than the hour their
 * rate limit counts (`photoEditRows.sweepPhotoEditTickets`).
 */
crons.interval(
  "sweep photo edit render tickets",
  { hours: 1 },
  internal.photoEditRows.sweepPhotoEditTickets,
  {},
);

/**
 * NEO-677 — the nightly MLB sync: clubs and leagues, rosters (closed one-season
 * stints, releases, rehab skipped) and the people changes feed, with every
 * disagreement left as a suggestion in Team and Player Management. Daily at
 * 06:37 UTC (the small hours in the US, after the day's transactions are in).
 * A no-op unless `MLB_SYNC_ENABLED` is "true" (production only, set after the
 * dry run has been read): the entry returns before any fetch or read. A night
 * over the safety thresholds writes nothing and reports. See `mlbSync.ts` and
 * `docs/operations/neo677-mlb-nightly.md`.
 */
crons.daily(
  "sync MLB teams, rosters and people",
  { hourUTC: 6, minuteUTC: 37 },
  internal.mlbSync.nightly,
  {},
);

/**
 * NEO-771 — the nightly football sync (nflverse): the season's rosters (a
 * season added to each player's stint on his team, a CUT closing an open one)
 * and its head coaches, with every disagreement left as an "nflverse:"
 * suggestion in Player Management. Daily at 07:37 UTC (nflverse refreshes at
 * about 07:00Z, and the MLB night has its own hour). A no-op unless
 * `FOOTBALL_SYNC_ENABLED` is "true": the entry returns before any fetch or
 * read. See `footballSync.ts` and `docs/operations/neo-771-football-nightly.md`.
 */
crons.daily(
  "sync football rosters and coaches",
  { hourUTC: 7, minuteUTC: 37 },
  internal.footballSync.nightly,
  {},
);

/**
 * NEO-772 — the nightly college football sync (CollegeFootballData.com): the
 * season's rosters (a season added to each college player's stint on his NB
 * school, an undated stint dated, FBS and FCS players and head coaches created)
 * with every disagreement left as a "CFBD:" suggestion in Player Management.
 * Daily at 08:37 UTC, an hour after the NFL run, so that night's
 * `espnAthleteId` links exist for the id bridge. Its own lease, its own safety
 * stop and its own flag: a no-op unless `COLLEGE_SYNC_ENABLED` is "true" (the
 * entry returns before any fetch, `/info` read or write). See `collegeSync.ts`
 * and `docs/operations/neo-772-college-nightly.md`.
 */
crons.daily(
  "sync college football rosters and coaches",
  { hourUTC: 8, minuteUTC: 37 },
  internal.collegeSync.nightly,
  {},
);

/**
 * NEO-827 — the nightly NPB roster sync (npb.jp, the league's own site): each of
 * the twelve clubs' active roster (the roster page's season added to each
 * player's stint on his club's NB team, a continuing stint extended, a player NB
 * lacks created and linked by his npb.jp id) with every disagreement left as an
 * "NPB:" suggestion in Player Management. Daily at 09:37 UTC. Its own lease, its
 * own safety stop and its own flag: a no-op unless `NPB_SYNC_ENABLED` is "true"
 * (the entry returns before any fetch, read or write). See `npbSync.ts` and
 * `docs/operations/neo-827-npb-nightly.md`.
 */
crons.daily(
  "sync npb rosters",
  { hourUTC: 9, minuteUTC: 37 },
  internal.npbSync.nightly,
  {},
);

/**
 * NEO-834 — the nightly NBA and WNBA sync (sportsdataverse's hoopR and wehoop
 * release files, and ESPN's head coaches): each league's newest roster file (the
 * season added to each player's stint on his NB team, a continuing stint
 * extended, a player NB lacks created and linked by his ESPN id) and, while the
 * league is in its regular season, its head coaches, with every disagreement
 * left as a "hoopR:", "wehoop:" or "ESPN:" suggestion in Player Management.
 * Daily at 10:37 UTC. Its own lease, its own safety stop and its own flag: a
 * no-op unless `BASKETBALL_SYNC_ENABLED` is "true" (the entry returns before any
 * fetch, read or write). See `basketballSync.ts` and
 * `docs/operations/neo-834-basketball-nightly.md`.
 */
crons.daily(
  "sync nba and wnba rosters and coaches",
  { hourUTC: 10, minuteUTC: 37 },
  internal.basketballSync.nightly,
  {},
);

/**
 * NEO-835 — the nightly college basketball sync, men's and women's
 * (sportsdataverse's hoopR and wehoop release files, and ESPN's head coaches):
 * each gender's newest roster file (the season added to each player's stint on
 * his NB school, a D1 player NB lacks created and linked by his ESPN id) and,
 * inside its regular season, the D1 head coaches, with every real doubt left as
 * a "hoopR:", "wehoop:" or "ESPN:" suggestion in Player Management. Daily at
 * 11:37 UTC, an hour after the pro night. Its own lease, its own safety stop and
 * its own flag: a no-op unless `COLLEGE_BASKETBALL_SYNC_ENABLED` is "true" (the
 * entry returns before any fetch, read or write). See `collegeBasketballSync.ts`
 * and `docs/operations/neo-835-college-basketball-nightly.md`.
 */
crons.daily(
  "sync college basketball rosters and coaches",
  { hourUTC: 11, minuteUTC: 37 },
  internal.collegeBasketballSync.nightly,
  {},
);

/**
 * NEO-907 — the nightly NHL sync (sportsdataverse's NHL game-roster files, and
 * the NHL's own records for birth dates, the draft and head coaches): the newest
 * roster file (the season added to each dressed player's stint on his NB team, a
 * continuing stint extended, a player NB lacks created and linked by his NHL
 * id), this year's draftees (created with no stint), and the season's head
 * coaches, with every real doubt left as an "NHL:" suggestion in Player
 * Management. Daily at 12:37 UTC, after the other sports. Its own lease, its own
 * safety stop and its own flag: a no-op unless `HOCKEY_SYNC_ENABLED` is "true"
 * (the entry returns before any fetch, read or write). See `hockeySync.ts` and
 * `docs/operations/neo-907-nhl-nightly.md`.
 */
crons.daily(
  "sync nhl rosters, draft and coaches",
  { hourUTC: 12, minuteUTC: 37 },
  internal.hockeySync.nightly,
  {},
);

/**
 * NEO-956 - the nightly soccer sync: ESPN's club rosters, men's leagues then
 * women's (the season added to each listed player's stint on his NB club, a
 * continuing stint extended, a player NB lacks created and linked by his ESPN
 * id), with every real doubt left as an "ESPN:" suggestion in Player
 * Management. A club is written only while today is inside its season's dates.
 * Daily at 13:37 UTC, after the other sports, alongside the CFL. Its own lease, its own safety
 * stop and its own flag: a no-op unless `SOCCER_SYNC_ENABLED` is "true" (the
 * entry returns before any fetch, read or write). See `soccerSync.ts`.
 */
crons.daily(
  "sync soccer rosters",
  { hourUTC: 13, minuteUTC: 37 },
  internal.soccerSync.nightly,
  {},
);

/**
 * NEO-1033 — the nightly CFL roster sync (cfl.ca, the league's own site): each
 * of the nine clubs' active roster (the season added to each player's stint on
 * his club's NB team, a continuing stint extended, a player NB lacks created
 * and linked by his cfl.ca id) with every disagreement left as a "CFL"
 * suggestion in Player Management. Daily at 13:37 UTC, and it writes only from
 * June 1 to October 31: outside that the entry answers "Off season". Its own
 * lease, its own safety stop and its own flag: a no-op unless
 * `CFL_SYNC_ENABLED` is "true" (the entry returns before any fetch, read or
 * write). See `cflSync.ts` and `docs/operations/neo-1033-cfl-nightly.md`.
 */
crons.daily(
  "sync cfl rosters",
  { hourUTC: 13, minuteUTC: 37 },
  internal.cflSync.nightly,
  {},
);

/**
 * NEO-780 — the nightly BuySportsCards new-set check: for every year from the
 * admin's oldest year through the current one (NEO-1159), Sync Years (only when
 * a year is missing), Sync Sets and Sync Variant Types
 * through the Set Builder's own sync, as the configured owner, BSC only.
 * Daily at 12:00 UTC (after the MLB and football nights). A no-op unless
 * `BSC_NEW_SET_CHECK_ENABLED` is "true" and `BSC_NEW_SET_CHECK_OWNER` names a
 * user: the entry returns before any read or fetch. A 429 or a blocked BSC gate
 * stops the night and the next one picks up. See `bscNewSetCheck.ts` and
 * `docs/operations/neo-780-bsc-new-set-check.md`.
 */
crons.daily(
  "check BSC for new sets",
  { hourUTC: 12, minuteUTC: 0 },
  internal.bscNewSetCheck.nightly,
  {},
);

/**
 * NEO-787 — the admin dashboard's usage counts (users, cards in collections,
 * cards in inventory, each with the last 7 days), counted once a night into
 * one `usageSnapshots` row (Jason: "cache the numbers nightly rather than
 * calculating every time the page opens"). Daily at 06:00 UTC (midnight CST).
 * A failure (Clerk down, the key missing) throws and the last row stays. The
 * first value after a deploy: `npx convex run adminUsage:compute`. See
 * `adminUsage.ts`.
 */
crons.daily(
  "count usage for the admin dashboard",
  { hourUTC: 6, minuteUTC: 0 },
  internal.adminUsage.compute,
  {},
);

/**
 * NEO-940 — end the Clerk sessions the Set Up server executor left behind. An admin keeps ONE session
 * (`executorActorSessions`) for every run and fetch; this hourly sweep revokes the ones past 24 hours
 * and the ones whose user is no longer an admin (a session otherwise lives 7 days), by exact,
 * owner-checked session id, never "all of a user's sessions". See `executorSessions.ts`.
 */
crons.interval(
  "end aged and non-admin set up executor sessions",
  { hours: 1 },
  internal.executorSessions.sweepSessions,
  {},
);

/**
 * NEO-1185 — end the Clerk sessions the MCP opened and no one is claiming. A user keeps ONE session
 * (`mcpSessions`) for every MCP request that echoes none; this daily sweep revokes the ones not
 * claimed for 24 hours (a deleted account's included: Clerk answers "gone" and the row is dropped),
 * by exact, owner-checked session id, never "all of a user's sessions". A client that only echoes its
 * session never claims, so it gets a new one about once a day. See `mcpSessions.ts`.
 */
crons.daily(
  "end idle MCP sessions",
  { hourUTC: 8, minuteUTC: 23 },
  internal.mcpSessions.sweep,
  {},
);

/**
 * NEO-1118 — subscribe every connected eBay seller to order notices, or turn
 * a disabled subscription back on: covers a Connect whose subscribe failed.
 * Daily at 14:07 UTC. A no-op without `EBAY_ORDER_NOTICE_DESTINATION_ID` (a
 * fake-mode deployment has a constant one) or while eBay is paused. The
 * 15-minute poll above reads every sale whether or not this ever runs. See
 * `ebayOrderNotices.ts`.
 */
crons.daily(
  "ensure eBay order notice subscriptions",
  { hourUTC: 14, minuteUTC: 7 },
  internal.ebayOrderNotices.ensureAllOrderNotices,
  {},
);

export default crons;
