// NEO-789 (NEO-669 / NEO-430): the Playwright bypass proxy retries a GET once
// on a fresh socket, never retries other methods, times out a silent upstream,
// and never logs a query string. A local http server stands in for the preview.
import { afterEach, describe, expect, test } from "vitest";
import http from "node:http";
import { safePath, startProxy } from "../playwright/support/bypass-proxy.mjs";

const closers = [];
afterEach(async () => {
  while (closers.length) await new Promise((r) => closers.pop()(r));
});

const listen = (server) =>
  new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      closers.push((done) => {
        server.closeAllConnections?.();
        server.close(done);
      });
      resolve(server.address().port);
    });
  });

/** An upstream whose nth connection (1-based) is handled by behaviours[n-1]; the last repeats. */
async function upstream(behaviours) {
  const seen = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    const b = behaviours[Math.min(n, behaviours.length - 1)];
    n++;
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    if (b === "reset") req.socket.destroy();
    else if (b === "hang") return;
    else if (b === "slow") return void setTimeout(() => res.end("ok"), 400);
    else if (b === "headers-then-reset") {
      res.writeHead(200);
      res.write("part");
      setTimeout(() => req.socket.destroy(), 50);
      return;
    } else if (b === "streamed") {
      res.writeHead(200);
      res.write("fi");
      return void setTimeout(() => res.end("nal"), 300);
    }
    else res.end("ok");
  });
  const port = await listen(server);
  return { port, seen };
}

async function proxyTo(upPort, opts = {}) {
  const logs = [];
  const server = startProxy({
    upstream: new URL(`http://127.0.0.1:${upPort}`),
    bypass: "s3cret-value",
    port: 0,
    transport: http,
    log: (l) => logs.push(l),
    ...opts,
  });
  await new Promise((r) => server.once("listening", r));
  closers.push((done) => {
    server.closeAllConnections?.();
    server.close(done);
  });
  return { port: server.address().port, logs };
}

/** Like `call`, but resolves with how the response ended instead of rejecting on an abort. */
const callRaw = (port, path) =>
  new Promise((resolve) => {
    const r = http.request({ port, host: "127.0.0.1", path, method: "GET", agent: false }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, body, aborted: res.aborted }));
      res.on("aborted", () => resolve({ status: res.statusCode, body, aborted: true }));
      res.on("error", () => resolve({ status: res.statusCode, body, aborted: true }));
    });
    r.on("error", (err) => resolve({ status: null, body: "", aborted: true, err }));
    r.end();
  });

const call = (port, path, method = "GET") =>
  new Promise((resolve, reject) => {
    const r = http.request({ port, host: "127.0.0.1", path, method, agent: false }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    r.on("error", reject);
    r.end(method === "POST" ? "x=1" : undefined);
  });

describe("bypass proxy", () => {
  test("safePath drops the query and fragment", () => {
    expect(safePath("/a/b?token=abc&x=1")).toBe("/a/b");
    expect(safePath("/a#frag")).toBe("/a");
    expect(safePath("?q=1")).toBe("/");
  });

  test("safePath redacts token-like segments and keeps ordinary ones", () => {
    expect(safePath("/track/Ab3_-Zq9Xw1Yt5Ur7Io2Pl?token=x")).toBe("/track/<redacted>");
    expect(safePath("/assets/index-AbC123.js")).toBe("/assets/index-AbC123.js");
    expect(safePath("/sets/short")).toBe("/sets/short");
  });

  test("a bearer token in the path and its query never reach a log line", async () => {
    const up = await upstream(["reset"]);
    const { port, logs } = await proxyTo(up.port);
    const r = await call(port, "/track/Ab3_-Zq9Xw1Yt5Ur7Io2Pl?token=x");
    expect(r.status).toBe(502);
    expect(logs.length).toBeGreaterThan(0);
    for (const l of logs) {
      expect(l).not.toContain("Ab3_-Zq9Xw1Yt5Ur7Io2Pl");
      expect(l).not.toContain("token=x");
      expect(l).not.toContain("?");
    }
    expect(logs[0]).toContain("/track/<redacted>");
  });

  test("a reset after the headers went out is one error, no retry, and the client sees an aborted response", async () => {
    const up = await upstream(["headers-then-reset", "ok"]);
    const { port, logs } = await proxyTo(up.port);
    const r = await callRaw(port, "/stream");
    expect(r.status).not.toBe(502);
    expect(r.aborted).toBe(true);
    expect(up.seen).toHaveLength(1);
    const errs = logs.filter((l) => l.startsWith("proxy error:"));
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain("headers sent: true");
  });

  test("the pre-headers timeout is cleared once headers arrive: a body that finishes later still completes", async () => {
    const up = await upstream(["streamed"]);
    const { port, logs } = await proxyTo(up.port, { timeoutMs: 100 });
    const r = await call(port, "/long");
    expect(r).toEqual({ status: 200, body: "final" });
    expect(up.seen).toHaveLength(1);
    expect(logs.filter((l) => l.startsWith("proxy error:"))).toHaveLength(0);
  });

  test("a HEAD whose first connection is reset is retried once", async () => {
    const up = await upstream(["reset", "ok"]);
    const { port, logs } = await proxyTo(up.port);
    const r = await call(port, "/page", "HEAD");
    expect(r.status).toBe(200);
    expect(up.seen).toHaveLength(2);
    expect(up.seen.map((s) => s.method)).toEqual(["HEAD", "HEAD"]);
    expect(logs.filter((l) => l.startsWith("proxy retry ok:"))).toHaveLength(1);
  });

  test("a GET whose first connection is reset is retried once and succeeds, with the bypass headers", async () => {
    const up = await upstream(["reset", "ok"]);
    const { port, logs } = await proxyTo(up.port);
    const r = await call(port, "/page?token=SECRET123");
    expect(r).toEqual({ status: 200, body: "ok" });
    expect(up.seen).toHaveLength(2);
    expect(up.seen[1].headers["x-vercel-protection-bypass"]).toBe("s3cret-value");
    expect(up.seen[1].headers["x-vercel-skip-toolbar"]).toBe("1");
    expect(logs.filter((l) => l.startsWith("proxy error:"))).toHaveLength(1);
    expect(logs.filter((l) => l.startsWith("proxy retry ok:"))).toHaveLength(1);
    expect(logs.join("\n")).toContain("GET /page attempt 1");
    expect(logs.join("\n")).not.toMatch(/SECRET123|s3cret-value|token=/);
  });

  test("a GET that fails twice gives a 502 after exactly two attempts", async () => {
    const up = await upstream(["reset"]);
    const { port, logs } = await proxyTo(up.port);
    const r = await call(port, "/p?token=SECRET123");
    expect(r.status).toBe(502);
    expect(up.seen).toHaveLength(2);
    expect(logs.filter((l) => l.startsWith("proxy error:"))).toHaveLength(2);
  });

  test("a POST is never retried", async () => {
    const up = await upstream(["reset", "ok"]);
    const { port, logs } = await proxyTo(up.port);
    const r = await call(port, "/submit?token=SECRET123", "POST");
    expect(r.status).toBe(502);
    expect(up.seen).toHaveLength(1);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^proxy error: POST \/submit attempt 1 after \d+ms/);
    expect(logs[0]).not.toContain("SECRET123");
  });

  test("a silent upstream times out and the GET is retried once", async () => {
    const up = await upstream(["hang"]);
    const { port, logs } = await proxyTo(up.port, { timeoutMs: 150 });
    const t0 = Date.now();
    const r = await call(port, "/slow?token=SECRET123");
    expect(r.status).toBe(502);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(up.seen).toHaveLength(2);
    expect(logs.filter((l) => l.includes("upstream timeout after 150ms"))).toHaveLength(2);
  });

  test("a POST whose upstream sends headers after the timeout still succeeds (no timeout for non-GET)", async () => {
    const up = await upstream(["slow"]);
    const { port, logs } = await proxyTo(up.port, { timeoutMs: 100 });
    const r = await call(port, "/api/auth", "POST");
    expect(r).toEqual({ status: 200, body: "ok" });
    expect(up.seen).toHaveLength(1);
    expect(logs).toHaveLength(0);
  });

  test("a browser that goes away destroys the upstream request and logs client gone, not an error", async () => {
    const up = await upstream(["hang"]);
    const { port, logs } = await proxyTo(up.port, { timeoutMs: 5000 });
    await new Promise((resolve) => {
      const r = http.request({ port, host: "127.0.0.1", path: "/x?token=SECRET123", agent: false });
      r.on("error", () => {});
      r.end();
      setTimeout(() => {
        r.destroy();
        resolve();
      }, 100);
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(logs.filter((l) => l.startsWith("proxy client gone:"))).toHaveLength(1);
    expect(logs.filter((l) => l.startsWith("proxy error:"))).toHaveLength(0);
    expect(up.seen).toHaveLength(1);
    expect(logs.join("\n")).not.toContain("SECRET123");
  });
});
