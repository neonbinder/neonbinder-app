/**
 * NEO-771 (S3): a streaming CSV reader for the nflverse files (D13).
 *
 * The files are RFC 4180 CSV as R writes them: a header row, comma separated,
 * a field that holds a comma, quote or line break is quoted, and a quote inside
 * a quoted field is doubled. Real rows need the quoting: every `headshot` URL
 * carries `f_auto,q_auto`, and a college can be "East Marrow, Upper State".
 *
 * Streaming, and keeping only the columns asked for, is the memory rule of D13:
 * the adapter feeds decoded chunks in as they arrive, so the whole body is never
 * held as one string (players.csv is 7.7 MB of text, held twice over as UTF-16),
 * and each record holds only the handful of columns the sync reads, not the 36
 * to 46 a row carries.
 *
 * Columns are found by header name, never by position (plan §8 risk 10), so a
 * reordered file still reads and a renamed column fails loudly. Every failure is
 * a result, never a throw:
 *  - a requested column the header does not have;
 *  - a duplicated header name (a column read by name would be ambiguous);
 *  - a row with a different field count from the header (its fields no longer
 *    line up, so none of them can be trusted);
 *  - a quote closed in the middle of a field, or never closed at all.
 * A failed file fails as a whole: the caller writes nothing for its scope rather
 * than act on a half-read list (MLB D12).
 *
 * Accepted leniencies, all of them harmless to the column alignment: a leading
 * UTF-8 BOM is dropped; CRLF, LF and a lone CR all end a row; a blank line is
 * skipped; a quote in the middle of an unquoted field is kept as a literal
 * character.
 */

/** One row, holding only the requested columns, each as the raw field text. */
export type CsvRecord<C extends string> = { readonly [K in C]: string };

export type CsvOutcome = { ok: true; rows: number } | { ok: false; error: string };

export type CsvParser = {
  /** Feeds the next piece of text. Returns false once the parse has failed (stop feeding). */
  push(text: string): boolean;
  /** Ends the input. The outcome of the whole parse. */
  end(): CsvOutcome;
};

/**
 * A streaming parser that calls `onRecord` once per data row, with only
 * `columns` kept. `onRecord` runs as each row completes, so the caller can
 * narrow it and drop the raw strings straight away.
 */
export function createCsvParser<C extends string>(
  columns: readonly C[],
  onRecord: (record: CsvRecord<C>, line: number) => void,
): CsvParser {
  // Field and row state, carried across chunk boundaries.
  let field = "";
  let row: string[] = [];
  /** The field began with a quote and its closing quote has not been seen. */
  let inQuotes = false;
  /** Inside a quoted field, the last character was a quote: `""` or the close. */
  let quoteSeen = false;
  /** The quoted part of this field has closed; only a separator may follow. */
  let quoteClosed = false;
  /** The last character was a CR, so an LF straight after it is the same line end. */
  let afterCr = false;
  let started = false;
  let line = 1;
  let rowLine = 1;

  // Header state.
  let header: string[] | null = null;
  /** Field index -> requested column name, for the columns kept. */
  let keep: Map<number, C> | null = null;
  let dataRows = 0;
  let failure: string | null = null;

  const fail = (reason: string): false => {
    failure ??= `CSV ${reason}`;
    return false;
  };

  const finishRow = (): boolean => {
    row.push(field);
    field = "";
    const fields = row;
    row = [];
    const atLine = rowLine;
    // A blank line is one empty field: skipped, not a record.
    if (fields.length === 1 && fields[0] === "") return true;
    if (header === null) {
      header = fields;
      const seen = new Set<string>();
      for (const name of header) {
        if (seen.has(name)) return fail(`header repeats the column "${name}"`);
        seen.add(name);
      }
      keep = new Map();
      for (const name of columns) {
        const at = header.indexOf(name);
        if (at < 0) return fail(`header has no "${name}" column`);
        keep.set(at, name);
      }
      return true;
    }
    if (fields.length !== header.length) {
      return fail(`row at line ${atLine} has ${fields.length} fields, the header has ${header.length}`);
    }
    const record = {} as { [K in C]: string };
    for (const [at, name] of keep ?? []) record[name] = fields[at];
    dataRows += 1;
    onRecord(record, atLine);
    return true;
  };

  const push = (text: string): boolean => {
    if (failure !== null) return false;
    let i = 0;
    if (!started && text.length > 0) {
      started = true;
      if (text.charCodeAt(0) === 0xfeff) i = 1;
    }
    for (; i < text.length; i++) {
      const ch = text[i];
      if (afterCr) {
        afterCr = false;
        if (ch === "\n") continue;
      }
      if (inQuotes) {
        if (quoteSeen) {
          quoteSeen = false;
          if (ch === '"') {
            field += '"';
            continue;
          }
          // The previous quote closed the field: fall through to read `ch` unquoted.
          inQuotes = false;
          quoteClosed = true;
        } else if (ch === '"') {
          quoteSeen = true;
          continue;
        } else {
          if (ch === "\n") line += 1;
          field += ch;
          continue;
        }
      }
      if (ch === ",") {
        row.push(field);
        field = "";
        quoteClosed = false;
        continue;
      }
      if (ch === "\n" || ch === "\r") {
        if (ch === "\r") afterCr = true;
        quoteClosed = false;
        if (!finishRow()) return false;
        line += 1;
        rowLine = line;
        continue;
      }
      if (quoteClosed) return fail(`row at line ${rowLine} has text after a closing quote`);
      if (ch === '"' && field === "" && !inQuotes) {
        inQuotes = true;
        continue;
      }
      field += ch;
    }
    return true;
  };

  const end = (): CsvOutcome => {
    if (failure === null) {
      if (inQuotes && !quoteSeen) {
        fail(`row at line ${rowLine} opens a quote that never closes`);
      } else {
        inQuotes = false;
        // The last row, when the file does not end on a line break.
        if (field !== "" || row.length > 0 || quoteSeen) finishRow();
        quoteSeen = false;
        if (failure === null && header === null) fail("has no header row");
      }
    }
    return failure === null ? { ok: true, rows: dataRows } : { ok: false, error: failure };
  };

  return { push, end };
}

/** The whole of `text` parsed at once, for a body already in memory (tests, small files). */
export function parseCsv<C extends string>(
  text: string,
  columns: readonly C[],
): { ok: true; records: CsvRecord<C>[] } | { ok: false; error: string } {
  const records: CsvRecord<C>[] = [];
  const parser = createCsvParser(columns, (record) => {
    records.push(record);
  });
  parser.push(text);
  const outcome = parser.end();
  return outcome.ok ? { ok: true, records } : outcome;
}

// ---------------------------------------------------------------------------
// Narrowing helpers. A CSV field is always text; these turn it into a typed
// value or `undefined`, never a guess. An empty or blank field is absent.

/** The field as written, or `undefined` when it is empty or only spaces. Never trimmed: a key is kept exactly. */
export function csvText(value: string): string | undefined {
  return value.trim() === "" ? undefined : value;
}

/** A whole number written as plain digits (an optional leading minus), or `undefined`. */
export function csvInt(value: string): number | undefined {
  if (!/^-?\d{1,15}$/.test(value)) return undefined;
  return Number(value);
}

/** A calendar date written `YYYY-MM-DD` that exists, or `undefined`. */
export function csvDate(value: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d
    ? value
    : undefined;
}

/** A field that matches `pattern` in full, or `undefined`. For ids and codes. */
export function csvMatch(value: string, pattern: RegExp): string | undefined {
  return pattern.test(value) ? value : undefined;
}
