/**
 * Text with its random ids and current-time stamps blanked, for a test that
 * says a short value ("1997", a ZIP code, a marketplace's error number) never
 * appears in it. A UUID or a millisecond clock holds any given few digits now
 * and then, which fails such a test by chance (NEO-1107: request id
 * "…1d9199754a76" against "1997").
 *
 * Only a whole UUID and a stamp from around now are blanked. A time a test
 * picked itself, and every other number, stays as it is.
 */
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const STAMP = /\b\d{13}(?:\.\d+)?\b/g;
const AROUND_NOW_MS = 24 * 60 * 60 * 1000;

export function withoutRandomDigits(text: string): string {
  return text
    .replace(UUID, "<id>")
    .replace(STAMP, (stamp) => (Math.abs(Number(stamp) - Date.now()) < AROUND_NOW_MS ? "<time>" : stamp));
}
