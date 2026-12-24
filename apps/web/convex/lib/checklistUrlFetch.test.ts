/**
 * NEO-941 (B3) — the server's checklist fetch, against a stubbed `fetch`. Nothing
 * here reaches a network (the project's guard would fail it).
 */
import { describe, expect, test, vi } from "vitest";
import { CHECKLIST_URL_PDF_MAX_BYTES, MAX_HOPS, checkChecklistUrl, fetchChecklistFile } from "./checklistUrlFetch";
import { CHECKLIST_URL_HOSTS, NO_LINK_HOSTS, PASTE_THE_TEXT } from "./checklistUrlHosts";

const HOSTS = ["files.example-publisher.test"];
const OK_URL = "https://files.example-publisher.test/checklists/2026-set.csv";

const CSV = new TextEncoder().encode("Card,Player,Team\n1,A B,C D\n");

function reply(body: Uint8Array | null, init: ResponseInit = {}): Response {
  return new Response(body, { status: 200, ...init });
}

/** A body of `total` bytes in 64 KB chunks, with no Content-Length. */
function streamOf(total: number, first: number[] = []): Response {
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= total) return controller.close();
      const size = Math.min(64 * 1024, total - sent);
      const chunk = new Uint8Array(size);
      if (sent === 0) chunk.set(first);
      sent += size;
      controller.enqueue(chunk);
    },
  });
  return new Response(stream, { status: 200 });
}

const stub = (fn: (url: string, init?: RequestInit) => Response | Promise<Response>) =>
  vi.fn(async (url: string | URL | Request, init?: RequestInit) => fn(String(url), init)) as unknown as typeof fetch;

describe("which addresses may be fetched", () => {
  test("no host is proved yet: every link says to paste the text, and nothing is fetched", async () => {
    expect(CHECKLIST_URL_HOSTS).toEqual([]);
    const fetchImpl = stub(() => reply(CSV));
    const out = await fetchChecklistFile(OK_URL, { fetchImpl });
    expect(out).toEqual({ ok: false, reason: "no-hosts", message: "Paste the checklist's text instead." });
    expect(NO_LINK_HOSTS).toBe("Paste the checklist's text instead.");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test.each([
    ["not an address", "files example"],
    ["plain http", "http://files.example-publisher.test/a.csv"],
    ["another scheme", "ftp://files.example-publisher.test/a.csv"],
    ["a user in the address", "https://user@files.example-publisher.test/a.csv"],
    ["a password in the address", "https://user:pw@files.example-publisher.test/a.csv"],
    ["another port", "https://files.example-publisher.test:8443/a.csv"],
    ["an IPv4 literal", "https://93.184.216.34/a.csv"],
    ["a loopback address", "https://127.0.0.1/a.csv"],
    ["a loopback address written in hex", "https://0x7f.1/a.csv"],
    ["a loopback address written as one number", "https://2130706433/a.csv"],
    ["an IPv6 literal", "https://[::1]/a.csv"],
  ])("refuses %s", async (_what, url) => {
    const fetchImpl = stub(() => reply(CSV));
    const out = await fetchChecklistFile(url, { fetchImpl, hosts: HOSTS });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.reason).toBe("address");
      expect(out.message.endsWith(PASTE_THE_TEXT)).toBe(true);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("refuses a host that is not on the list, a sub-domain of one, and a look-alike", () => {
    for (const url of [
      "https://other.example.test/a.csv",
      "https://evil.files.example-publisher.test/a.csv",
      "https://files.example-publisher.test.evil.test/a.csv",
      "https://example-publisher.test/a.csv",
    ]) {
      const out = checkChecklistUrl(url, HOSTS);
      expect(out).toMatchObject({ ok: false, reason: "host" });
    }
  });

  test("takes the listed host, its port 443 spelled out and any case", () => {
    expect(checkChecklistUrl(OK_URL, HOSTS).ok).toBe(true);
    expect(checkChecklistUrl("https://FILES.example-publisher.test:443/a.csv", HOSTS).ok).toBe(true);
  });
});

describe("redirects", () => {
  test("a hop to a host that is not listed is refused and never fetched", async () => {
    const calls: string[] = [];
    const fetchImpl = stub((url) => {
      calls.push(url);
      return new Response(null, { status: 302, headers: { location: "https://169.254.169.254/latest" } });
    });
    const out = await fetchChecklistFile(OK_URL, { fetchImpl, hosts: HOSTS });
    expect(out).toMatchObject({ ok: false, reason: "address" });
    expect(calls).toEqual([OK_URL]);
  });

  test("never asks the runtime to follow one itself", async () => {
    const fetchImpl = stub(() => reply(CSV));
    await fetchChecklistFile(OK_URL, { fetchImpl, hosts: HOSTS });
    const init = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0][1];
    expect(init.redirect).toBe("manual");
  });

  test("follows hops to listed hosts, relative ones included, up to the limit", async () => {
    let n = 0;
    const fetchImpl = stub((url) => {
      if (n++ < MAX_HOPS) {
        return new Response(null, { status: 301, headers: { location: `/hop-${n}.csv` } });
      }
      expect(url).toBe(`https://files.example-publisher.test/hop-${MAX_HOPS}.csv`);
      return reply(CSV);
    });
    const out = await fetchChecklistFile(OK_URL, { fetchImpl, hosts: HOSTS });
    expect(out.ok).toBe(true);
  });

  test("a response that followed a redirect, or came from another address than the one checked, is refused unread", async () => {
    const withUrl = (res: Response, props: { url?: string; redirected?: boolean }) => {
      Object.defineProperty(res, "url", { value: props.url ?? "" });
      Object.defineProperty(res, "redirected", { value: props.redirected ?? false });
      return res;
    };
    const redirected = await fetchChecklistFile(OK_URL, {
      fetchImpl: stub(() => withUrl(reply(CSV), { url: OK_URL, redirected: true })),
      hosts: HOSTS,
    });
    expect(redirected).toMatchObject({ ok: false, reason: "redirects" });
    const elsewhere = await fetchChecklistFile(OK_URL, {
      fetchImpl: stub(() => withUrl(reply(CSV), { url: "https://evil.example.test/x.csv" })),
      hosts: HOSTS,
    });
    expect(elsewhere).toMatchObject({ ok: false, reason: "redirects" });
    // The same address (a fragment never reaches `res.url`) and a blank url both pass.
    const same = await fetchChecklistFile(`${OK_URL}#top`, {
      fetchImpl: stub(() => withUrl(reply(CSV), { url: OK_URL })),
      hosts: HOSTS,
    });
    expect(same.ok).toBe(true);
    expect((await fetchChecklistFile(OK_URL, { fetchImpl: stub(() => reply(CSV)), hosts: HOSTS })).ok).toBe(true);
  });

  test("one hop too many is refused", async () => {
    const fetchImpl = stub(() => new Response(null, { status: 302, headers: { location: "/again.csv" } }));
    const out = await fetchChecklistFile(OK_URL, { fetchImpl, hosts: HOSTS });
    expect(out).toMatchObject({ ok: false, reason: "redirects" });
  });
});

describe("what comes back", () => {
  test("a 200 body is returned as bytes", async () => {
    const out = await fetchChecklistFile(OK_URL, { fetchImpl: stub(() => reply(CSV)), hosts: HOSTS });
    expect(out.ok && Array.from(out.bytes)).toEqual(Array.from(CSV));
  });

  test("anything but 200 is a refusal that says the status", async () => {
    for (const status of [403, 404, 206, 500]) {
      const out = await fetchChecklistFile(OK_URL, {
        fetchImpl: stub(() => new Response("no", { status })),
        hosts: HOSTS,
      });
      expect(out).toMatchObject({ ok: false, reason: "status" });
      if (!out.ok) expect(out.message).toContain(String(status));
    }
  });

  test("a failed request is an unreachable address, not a throw", async () => {
    const fetchImpl = stub(() => {
      throw new TypeError("fetch failed");
    });
    expect(await fetchChecklistFile(OK_URL, { fetchImpl, hosts: HOSTS })).toMatchObject({
      ok: false,
      reason: "unreachable",
    });
  });
});

describe("the byte cap", () => {
  const PDF_HEAD = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
  const ZIP_HEAD = [0x50, 0x4b, 0x03, 0x04];
  const MB = 1024 * 1024;

  test("a declared length over 10 MB is refused before the body is read", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ cancel });
    const res = new Response(body, { status: 200, headers: { "content-length": String(CHECKLIST_URL_PDF_MAX_BYTES + 1) } });
    const out = await fetchChecklistFile(OK_URL, { fetchImpl: stub(() => res), hosts: HOSTS });
    expect(out).toMatchObject({ ok: false, reason: "too-big" });
    await Promise.resolve();
    expect(cancel).toHaveBeenCalled();
  });

  test("a PDF over 10 MB (an action holds 64 MB) with no Content-Length is cut off", async () => {
    const out = await fetchChecklistFile(OK_URL, {
      fetchImpl: stub(() => streamOf(CHECKLIST_URL_PDF_MAX_BYTES + 1, PDF_HEAD)),
      hosts: HOSTS,
    });
    expect(out).toMatchObject({ ok: false, reason: "too-big" });
  });

  test("a PDF of exactly the cap is kept", async () => {
    const out = await fetchChecklistFile(OK_URL, {
      fetchImpl: stub(() => streamOf(CHECKLIST_URL_PDF_MAX_BYTES, PDF_HEAD)),
      hosts: HOSTS,
    });
    expect(out.ok && out.bytes.length).toBe(CHECKLIST_URL_PDF_MAX_BYTES);
  });

  test("a spreadsheet is held to 10 MB, with or without a Content-Length", async () => {
    const without = await fetchChecklistFile(OK_URL, {
      fetchImpl: stub(() => streamOf(11 * MB, ZIP_HEAD)),
      hosts: HOSTS,
    });
    expect(without).toMatchObject({ ok: false, reason: "too-big" });
    const body = new Uint8Array(11 * MB);
    body.set(ZIP_HEAD);
    const withLength = await fetchChecklistFile(OK_URL, {
      fetchImpl: stub(() => reply(body, { headers: { "content-length": String(body.length) } })),
      hosts: HOSTS,
    });
    expect(withLength).toMatchObject({ ok: false, reason: "too-big" });
  });

  test("text is held to the paste limit", async () => {
    const out = await fetchChecklistFile(OK_URL, {
      fetchImpl: stub(() => streamOf(3 * MB)),
      hosts: HOSTS,
    });
    expect(out).toMatchObject({ ok: false, reason: "too-big" });
  });

  test("a body that lies about a small Content-Length is still counted", async () => {
    const res = streamOf(CHECKLIST_URL_PDF_MAX_BYTES + 1, PDF_HEAD);
    const liar = new Response(res.body, { status: 200, headers: { "content-length": "100" } });
    const out = await fetchChecklistFile(OK_URL, { fetchImpl: stub(() => liar), hosts: HOSTS });
    expect(out).toMatchObject({ ok: false, reason: "too-big" });
  });
});

describe("the deadline", () => {
  test("a site that never answers is given up on", async () => {
    const fetchImpl = stub(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }) as unknown as Response,
    );
    const out = await fetchChecklistFile(OK_URL, { fetchImpl, hosts: HOSTS, deadlineMs: 25 });
    expect(out).toMatchObject({ ok: false, reason: "timeout" });
  });

  test("a body that stalls part way is given up on", async () => {
    const fetchImpl = stub((_url, init) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
        },
      });
      return new Response(stream, { status: 200 });
    });
    const out = await fetchChecklistFile(OK_URL, { fetchImpl, hosts: HOSTS, deadlineMs: 25 });
    expect(out).toMatchObject({ ok: false, reason: "timeout" });
  });
});
