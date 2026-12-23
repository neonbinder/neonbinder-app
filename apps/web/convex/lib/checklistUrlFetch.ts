/**
 * NEO-941 (B3, D8) — fetch a publisher's checklist file for the server, safely.
 *
 * Jason, 2026-12-22 (J3): "so long as the agent feels it is reliable it is
 * acceptable". A link is one way an agent brings a file in; text is the other
 * (`publishedChecklistImport`). The fetch holds the same line as everything
 * else here: nothing is trusted from the address.
 *
 *  - https on port 443 only, no user:password in the address, no IP literal;
 *  - the host must be exactly one of `CHECKLIST_URL_HOSTS` (empty until a probe
 *    proves one, then every link says to paste the text instead);
 *  - redirects are never followed by the runtime: each hop is read and
 *    re-checked against the same rules, at most `MAX_HOPS` of them;
 *  - the body is streamed and counted; over the cap for the kind of file it is
 *    (10 MB PDF, 10 MB spreadsheet, the paste limit for text) it is dropped, with
 *    or without a Content-Length. The PDF cap is lower than the panel's 20 MB
 *    because an action runs in 64 MB of memory: measured on a dev deployment, a
 *    dense 300-page 10.7 MB PDF reads in 4 s, while about 16 MB runs it out of
 *    memory. A bigger file is pasted as text instead;
 *  - one deadline for the whole exchange, headers and body;
 *  - what the file IS is decided by its first bytes (`sniffChecklistFile`), never
 *    by the address or the Content-Type.
 * Every refusal is `{ ok: false, message }`, in words the agent can act on.
 */
import {
  CHECKLIST_TEXT_MAX_BYTES,
  CHECKLIST_XLSX_MAX_BYTES,
  sniffChecklistFile,
} from "../../lib/checklists/read-checklist-file";
import { CHECKLIST_URL_HOSTS, NO_LINK_HOSTS, PASTE_THE_TEXT, isChecklistUrlHost } from "./checklistUrlHosts";

/** The most a fetched PDF may be: what an action's 64 MB holds with room to read it (measured, see above). */
export const CHECKLIST_URL_PDF_MAX_BYTES = 10 * 1024 * 1024;
/** Redirect hops followed, each one re-checked. */
export const MAX_HOPS = 3;
/** The whole exchange, headers and body. */
export const CHECKLIST_FETCH_DEADLINE_MS = 30_000;

export type ChecklistUrlFetch =
  | { ok: true; bytes: Uint8Array; url: URL }
  | { ok: false; reason: ChecklistUrlRefusal; message: string };

export type ChecklistUrlRefusal =
  | "no-hosts"
  | "address"
  | "host"
  | "redirects"
  | "status"
  | "too-big"
  | "timeout"
  | "unreachable";

const refuse = (reason: ChecklistUrlRefusal, message: string): ChecklistUrlFetch => ({
  ok: false,
  reason,
  message,
});

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * Why `raw` is not an address the server may fetch, or the parsed address.
 * The URL parser has already turned 0x7f.1 and 2130706433 into dotted decimal.
 */
export function checkChecklistUrl(
  raw: string,
  hosts: readonly string[] = CHECKLIST_URL_HOSTS,
): { ok: true; url: URL } | { ok: false; reason: ChecklistUrlRefusal; message: string } {
  if (hosts.length === 0) return { ok: false, reason: "no-hosts", message: NO_LINK_HOSTS };
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, reason: "address", message: `That isn't a web address. ${PASTE_THE_TEXT}` };
  }
  if (url.protocol !== "https:") {
    return { ok: false, reason: "address", message: `Only https links can be fetched. ${PASTE_THE_TEXT}` };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, reason: "address", message: `A link with a name or password in it can't be fetched. ${PASTE_THE_TEXT}` };
  }
  if (url.port !== "" && url.port !== "443") {
    return { ok: false, reason: "address", message: `Only the standard https port can be fetched. ${PASTE_THE_TEXT}` };
  }
  const host = url.hostname;
  if (IPV4.test(host) || host.includes(":") || host.startsWith("[")) {
    return { ok: false, reason: "address", message: `A link to a bare IP address can't be fetched. ${PASTE_THE_TEXT}` };
  }
  if (!isChecklistUrlHost(host, hosts)) {
    return { ok: false, reason: "host", message: `That site isn't one we fetch checklists from. ${PASTE_THE_TEXT}` };
  }
  return { ok: true, url };
}

/** The most bytes a file of this kind may be. A name-less sniff of its first bytes decides the kind. */
function capFor(head: Uint8Array): number {
  const kind = sniffChecklistFile("", head);
  if (kind === "xlsx") return CHECKLIST_XLSX_MAX_BYTES;
  if (kind === "pdf") return CHECKLIST_URL_PDF_MAX_BYTES;
  // Text (a name decides csv/tsv/txt later), an old .xls or nothing we read:
  // the smallest cap; the reader gives the proper refusal for the rest.
  return CHECKLIST_TEXT_MAX_BYTES;
}

const tooBig = (): ChecklistUrlFetch =>
  refuse("too-big", `That file is bigger than a set checklist can be. ${PASTE_THE_TEXT}`);

export type FetchChecklistOptions = {
  fetchImpl?: typeof fetch;
  hosts?: readonly string[];
  deadlineMs?: number;
};

/** Fetch one checklist file under the rules above. Never throws. */
export async function fetchChecklistFile(
  raw: string,
  options: FetchChecklistOptions = {},
): Promise<ChecklistUrlFetch> {
  const hosts = options.hosts ?? CHECKLIST_URL_HOSTS;
  const doFetch = options.fetchImpl ?? fetch;
  const signal = AbortSignal.timeout(options.deadlineMs ?? CHECKLIST_FETCH_DEADLINE_MS);
  try {
    let checked = checkChecklistUrl(raw, hosts);
    for (let hop = 0; ; hop++) {
      if (!checked.ok) return checked;
      const res = await doFetch(checked.url.toString(), {
        redirect: "manual",
        signal,
        headers: { Accept: "application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,text/plain,*/*;q=0.1" },
      });
      // N1 (security audit): the fetch is asked not to follow a redirect, so a
      // response that says it did, or that came from another address than the
      // one just checked, was never vetted: refuse it unread.
      if (answeredFromElsewhere(res, checked.url)) {
        await res.body?.cancel().catch(() => undefined);
        return refuse("redirects", `That link was answered from somewhere else. ${PASTE_THE_TEXT}`);
      }
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => undefined);
        const location = res.headers.get("location");
        if (hop >= MAX_HOPS || !location) {
          return refuse("redirects", `That link bounces too many times. ${PASTE_THE_TEXT}`);
        }
        let next: URL;
        try {
          next = new URL(location, checked.url);
        } catch {
          return refuse("redirects", `That link bounces somewhere that isn't an address. ${PASTE_THE_TEXT}`);
        }
        checked = checkChecklistUrl(next.toString(), hosts);
        continue;
      }
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => undefined);
        return refuse(
          "status",
          `The site answered ${res.status} instead of the file. ${PASTE_THE_TEXT}`,
        );
      }
      return await readBody(res, checked.url);
    }
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (name === "TimeoutError" || name === "AbortError") {
      return refuse("timeout", `The site took too long to hand over the file. ${PASTE_THE_TEXT}`);
    }
    return refuse("unreachable", `Couldn't reach that address. ${PASTE_THE_TEXT}`);
  }
}

/**
 * True when the response followed a redirect, or names a URL (`res.url`, which
 * never carries a fragment) other than the one that was checked and asked for.
 * An empty `url` (a stand-in response) names nothing.
 */
function answeredFromElsewhere(res: Response, asked: URL): boolean {
  if (res.redirected) return true;
  if (!res.url) return false;
  const expected = new URL(asked);
  expected.hash = "";
  return res.url !== expected.toString();
}

/** Read the body under the byte cap, declared length or not. */
async function readBody(res: Response, url: URL): Promise<ChecklistUrlFetch> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > CHECKLIST_URL_PDF_MAX_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    return tooBig();
  }
  if (!res.body) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    return bytes.length > capFor(bytes.subarray(0, 1024)) ? tooBig() : { ok: true, bytes, url };
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let cap = CHECKLIST_URL_PDF_MAX_BYTES;
  let capped = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
    if (!capped && total >= 1024) {
      // The kind is known from the first KB: its own cap from here on.
      cap = capFor(joinChunks(chunks, total).subarray(0, 1024));
      capped = true;
    }
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      return tooBig();
    }
  }
  const bytes = joinChunks(chunks, total);
  if (total > capFor(bytes.subarray(0, 1024))) return tooBig();
  return { ok: true, bytes, url };
}

function joinChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
