/**
 * NEO-1098 — whether Add Cards' tile asks a waiting card for its serial number:
 * "only show Serial Number if the set has a print run on it or we read a serial
 * number off of the card" (Jason, 2026-12-30). The review panel always asks.
 *
 * `serialNumber` is what was read off the card or typed for it, "" once cleared
 * (the field stays, to type the right one). `hasPrintRun` is the server's answer
 * about the proposed card (`intakeRuns.ts`). Pure, no imports: the web calls it.
 */
export function asksForSerial(row: { serialNumber?: string; hasPrintRun?: boolean }): boolean {
  return row.serialNumber !== undefined || row.hasPrintRun === true;
}
