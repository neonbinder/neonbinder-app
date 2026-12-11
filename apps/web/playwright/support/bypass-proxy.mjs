// localhost:3000 -> Vercel preview, injecting the deployment-protection
// bypass header on every request. Started by playwright.config.ts's
// `webServer` when PREVIEW_URL is set. Reads the secret from the environment;
// never logs it. (The Maestro runner's copy lives outside this repo.)
//
// NEO-669 / NEO-430: a page load sometimes hung ~40 s on a dead upstream
// connection and ended as a blank "proxy error" page. So:
//  - a GET/HEAD upstream gets a "no response headers yet" timeout, well under
//    Playwright's 30 s goto (other methods keep no timeout);
//  - a GET/HEAD that fails before any response headers arrive is retried once
//    on a fresh socket (agent: false, never a reused keep-alive socket).
//    Other methods are never retried: their body is not replayable and the
//    call may not be idempotent. Nothing is retried once headers have gone to
//    the browser;
//  - every error logs method, path WITHOUT its query (test tokens and the
//    bypass secret must never reach public Actions logs), elapsed ms, attempt
//    and whether the browser had already gone;
//  - the upstream request is destroyed when the browser goes away early; that
//    is "client gone", not an upstream failure.
// Started from this file's CLI entry; `startProxy` is exported for the test.
import http from "node:http";
import https from "node:https";
import { pathToFileURL } from "node:url";

export const UPSTREAM_TIMEOUT_MS = 12_000;

/** The request path with its query string and fragment removed. */
export const safePath = (url) => String(url ?? "").split(/[?#]/, 1)[0] || "/";

/**
 * @param {object} o
 * @param {URL} o.upstream
 * @param {string} o.bypass
 * @param {number} o.port
 * @param {number} [o.timeoutMs]
 * @param {typeof https} [o.transport] injectable for the test (a local http server)
 * @param {(line: string) => void} [o.log]
 */
export function startProxy({ upstream, bypass, port, timeoutMs = UPSTREAM_TIMEOUT_MS, transport = https, log = console.error }) {
  const server = http.createServer((req, res) => {
    const retryable = req.method === "GET" || req.method === "HEAD";
    const path = safePath(req.url);
    const started = Date.now();
    let clientGone = false;
    let headersSent = false;
    let current = null;
    let ending = false; // we are closing the browser's socket ourselves

    const gone = () => {
      if (res.writableEnded || ending) return;
      if (!clientGone) log(`proxy client gone: ${req.method} ${path} after ${Date.now() - started}ms`);
      clientGone = true;
      current?.destroy();
    };
    req.on("aborted", gone);
    res.on("close", gone);

    const attempt = (n) => {
      const upstreamReq = transport.request(
        {
          hostname: upstream.hostname,
          port: upstream.port || 443,
          path: req.url,
          method: req.method,
          // A retry must not land on a possibly dead pooled socket.
          ...(n > 1 ? { agent: false } : {}),
          headers: {
            ...req.headers,
            host: upstream.host,
            "x-vercel-protection-bypass": bypass,
            // NEO-548: keep Vercel's preview toolbar (a viewport-fixed round button on the
            // right edge) out of the page. On the phone project it sat over the drawer's
            // Sell button and intercepted the click. Vercel's "Disable toolbar for
            // automation" docs: the header's presence on the request to the preview URL is
            // enough. It rides only through this proxy, never to Convex or Clerk.
            "x-vercel-skip-toolbar": "1",
          },
        },
        (upstreamRes) => {
          upstreamReq.setTimeout(0); // headers are in; the timeout is for "no headers yet"
          headersSent = true;
          if (n > 1) log(`proxy retry ok: ${req.method} ${path} attempt ${n} after ${Date.now() - started}ms`);
          res.writeHead(upstreamRes.statusCode || 500, upstreamRes.headers);
          upstreamRes.pipe(res);
        },
      );
      current = upstreamReq;
      // Only GET/HEAD get the pre-headers timeout; a POST (auth, etc.) may
      // legitimately wait on a cold function and keeps the old no-timeout behaviour.
      if (retryable) upstreamReq.setTimeout(timeoutMs, () => upstreamReq.destroy(new Error(`upstream timeout after ${timeoutMs}ms`)));
      upstreamReq.on("error", (err) => {
        if (clientGone) return;
        log(
          `proxy error: ${req.method} ${path} attempt ${n} after ${Date.now() - started}ms: ${err.message} (client disconnected: ${clientGone}, headers sent: ${headersSent})`,
        );
        if (headersSent) {
          ending = true;
          res.destroy();
          return;
        }
        if (retryable && n === 1) {
          attempt(2);
          return;
        }
        res.statusCode = 502;
        res.end("proxy error");
      });
      // A GET/HEAD has no body to replay; anything else is piped once.
      if (retryable) {
        req.resume();
        upstreamReq.end();
      } else {
        req.pipe(upstreamReq);
      }
    };
    attempt(1);
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`Bypass proxy listening on http://localhost:${port} -> ${upstream.origin}`);
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startProxy({
    upstream: new URL(process.env.PREVIEW_URL),
    bypass: process.env.VERCEL_AUTOMATION_BYPASS_SECRET ?? "",
    port: Number(process.env.PROXY_PORT ?? 3000),
  });
}
