import { getFunctionName } from "convex/server";
import { describe, expect, test } from "vitest";
import crons from "./crons";
import { internal } from "./_generated/api";

// NEO-370: the sales poll is what turns a marketplace order into a removed
// box copy (BuySportsCards, and eBay since NEO-415). A rename or a dropped
// registration would stop it silently.
describe("crons", () => {
  test("polls marketplace sales every 15 minutes through listingSales.pollAll", () => {
    const job = crons.crons["poll marketplace sales"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "interval", minutes: 15 });
    expect(getFunctionName(job.name)).toBe(
      getFunctionName(internal.listingSales.pollAll),
    );
    expect(job.args).toEqual([{}]);
  });
});

// NEO-677: the nightly MLB sync is a no-op unless MLB_SYNC_ENABLED, but it must
// stay registered, daily at 06:37 UTC, or production never runs it.
describe("crons: MLB nightly sync", () => {
  test("runs daily at 06:37 UTC through mlbSync.nightly", () => {
    const job = crons.crons["sync MLB teams, rosters and people"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "daily", hourUTC: 6, minuteUTC: 37 });
    expect(getFunctionName(job.name)).toBe(
      getFunctionName(internal.mlbSync.nightly),
    );
    expect(job.args).toEqual([{}]);
  });
});

// NEO-771: the nightly football sync is a no-op unless FOOTBALL_SYNC_ENABLED,
// but it must stay registered, daily at 07:37 UTC, or production never runs it.
describe("crons: football nightly sync", () => {
  test("runs daily at 07:37 UTC through footballSync.nightly", () => {
    const job = crons.crons["sync football rosters and coaches"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "daily", hourUTC: 7, minuteUTC: 37 });
    expect(getFunctionName(job.name)).toBe(
      getFunctionName(internal.footballSync.nightly),
    );
    expect(job.args).toEqual([{}]);
  });
});

// NEO-772: the nightly college football sync is its own run (its own lease and
// flag), an hour after the NFL night so that night's espnAthleteId links exist.
describe("crons: college football nightly sync", () => {
  test("runs daily at 08:37 UTC through collegeSync.nightly", () => {
    const job = crons.crons["sync college football rosters and coaches"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "daily", hourUTC: 8, minuteUTC: 37 });
    expect(getFunctionName(job.name)).toBe(
      getFunctionName(internal.collegeSync.nightly),
    );
    expect(job.args).toEqual([{}]);
  });
});

// NEO-827: the nightly NPB sync is a no-op unless NPB_SYNC_ENABLED, but it must
// stay registered, daily at 09:37 UTC, or production never runs it.
describe("crons: NPB nightly sync", () => {
  test("runs daily at 09:37 UTC through npbSync.nightly", () => {
    const job = crons.crons["sync npb rosters"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "daily", hourUTC: 9, minuteUTC: 37 });
    expect(getFunctionName(job.name)).toBe(
      getFunctionName(internal.npbSync.nightly),
    );
    expect(job.args).toEqual([{}]);
  });
});

// NEO-834: the nightly NBA and WNBA sync is a no-op unless BASKETBALL_SYNC_ENABLED,
// but it must stay registered, daily at 10:37 UTC, or production never runs it.
describe("crons: NBA and WNBA nightly sync", () => {
  test("runs daily at 10:37 UTC through basketballSync.nightly", () => {
    const job = crons.crons["sync nba and wnba rosters and coaches"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "daily", hourUTC: 10, minuteUTC: 37 });
    expect(getFunctionName(job.name)).toBe(
      getFunctionName(internal.basketballSync.nightly),
    );
    expect(job.args).toEqual([{}]);
  });
});

// NEO-835: the nightly college basketball sync is a no-op unless
// COLLEGE_BASKETBALL_SYNC_ENABLED, but it must stay registered, daily at 11:37
// UTC (an hour after the pro night), or production never runs it.
describe("crons: college basketball nightly sync", () => {
  test("runs daily at 11:37 UTC through collegeBasketballSync.nightly", () => {
    const job = crons.crons["sync college basketball rosters and coaches"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "daily", hourUTC: 11, minuteUTC: 37 });
    expect(getFunctionName(job.name)).toBe(
      getFunctionName(internal.collegeBasketballSync.nightly),
    );
    expect(job.args).toEqual([{}]);
  });
});

// NEO-907: the nightly NHL sync is a no-op unless HOCKEY_SYNC_ENABLED, but it
// must stay registered, daily at 12:37 UTC, or production never runs it.
describe("crons: NHL nightly sync", () => {
  test("runs daily at 12:37 UTC through hockeySync.nightly", () => {
    const job = crons.crons["sync nhl rosters, draft and coaches"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "daily", hourUTC: 12, minuteUTC: 37 });
    expect(getFunctionName(job.name)).toBe(
      getFunctionName(internal.hockeySync.nightly),
    );
    expect(job.args).toEqual([{}]);
  });
});

// NEO-956: the nightly soccer sync is a no-op unless SOCCER_SYNC_ENABLED, but it
// must stay registered, daily at 13:37 UTC, or production never runs it.
describe("crons: soccer nightly sync", () => {
  test("runs daily at 13:37 UTC through soccerSync.nightly", () => {
    const job = crons.crons["sync soccer rosters"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "daily", hourUTC: 13, minuteUTC: 37 });
    expect(getFunctionName(job.name)).toBe(getFunctionName(internal.soccerSync.nightly));
    expect(job.args).toEqual([{}]);
  });
});

// NEO-1033: the nightly CFL sync is a no-op unless CFL_SYNC_ENABLED (and outside
// June to October), but it must stay registered, daily at 13:37 UTC, or
// production never runs it.
describe("crons: CFL nightly sync", () => {
  test("runs daily at 13:37 UTC through cflSync.nightly", () => {
    const job = crons.crons["sync cfl rosters"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "daily", hourUTC: 13, minuteUTC: 37 });
    expect(getFunctionName(job.name)).toBe(
      getFunctionName(internal.cflSync.nightly),
    );
    expect(job.args).toEqual([{}]);
  });
});

// NEO-780: the nightly BSC new-set check is a no-op unless
// BSC_NEW_SET_CHECK_ENABLED and its owner are set, but it must stay registered,
// daily at 12:00 UTC, or production never runs it.
describe("crons: BSC new-set check", () => {
  test("runs daily at 12:00 UTC through bscNewSetCheck.nightly", () => {
    const job = crons.crons["check BSC for new sets"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "daily", hourUTC: 12, minuteUTC: 0 });
    expect(getFunctionName(job.name)).toBe(
      getFunctionName(internal.bscNewSetCheck.nightly),
    );
    expect(job.args).toEqual([{}]);
  });
});

// NEO-656: nothing about a name lookup is stored any more, so neither tidy
// cron (aging a stranded lookup, forgetting a day-old one) exists.
describe("crons: tidy name lookups", () => {
  test("no cron reaches the tidy name rows", () => {
    expect(crons.crons["age stale name lookups"]).toBeUndefined();
    expect(crons.crons["forget expired name lookup output"]).toBeUndefined();
  });
});

// NEO-787: the admin dashboard's usage counts are cached nightly; a dropped
// registration would leave the block saying "Counts arrive after tonight's run."
// forever.
describe("crons: usage counts", () => {
  test("runs daily at 06:00 UTC through adminUsage.compute", () => {
    const job = crons.crons["count usage for the admin dashboard"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "daily", hourUTC: 6, minuteUTC: 0 });
    expect(getFunctionName(job.name)).toBe(
      getFunctionName(internal.adminUsage.compute),
    );
    expect(job.args).toEqual([{}]);
  });
});

// NEO-1118: the daily pass is a no-op without a destination id, but it must stay
// registered, or a seller whose subscribe failed at Connect never gets one.
describe("crons: eBay order notice subscriptions", () => {
  test("runs daily at 14:07 UTC through ebayOrderNotices.ensureAllOrderNotices", () => {
    const job = crons.crons["ensure eBay order notice subscriptions"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "daily", hourUTC: 14, minuteUTC: 7 });
    expect(getFunctionName(job.name)).toBe(
      getFunctionName(internal.ebayOrderNotices.ensureAllOrderNotices),
    );
    expect(job.args).toEqual([{}]);
  });
});
