/**
 * NEO-677 — read-only display of `players.birthDate` (an ISO `YYYY-MM-DD`,
 * NEO-676). Pure; no `Date`, so a viewer's timezone can never move the day.
 */

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "1994-05-04" -> "May 4, 1994"; anything that is not an ISO date -> null. */
export function formatBirthDate(birthDate: string): string | null {
  const m = ISO_DATE.exec(birthDate);
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${MONTHS[month - 1]} ${day}, ${Number(m[1])}`;
}

/** The year part of an ISO birth date, or null when it is not one. */
export function birthDateYear(birthDate: string): number | null {
  const m = ISO_DATE.exec(birthDate);
  return m ? Number(m[1]) : null;
}
