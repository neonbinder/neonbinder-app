import { afterEach, describe, expect, test, vi } from "vitest";
import {
  canonicalJson,
  CHUNK_CHARS,
  fetchCacheKey,
  MAX_CHUNK_BYTES,
  MAX_REQUEST_KEY_CHARS,
} from "./fetchCacheKey";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("NEO-681 fetchCacheKey", () => {
  test("the same request with its keys in another order is the same key, at every depth", () => {
    const a = fetchCacheKey("bsc", "checklist", "deployment", {
      year: ["2024"],
      setName: { id: "s1", label: "Base" },
    });
    const b = fetchCacheKey("bsc", "checklist", "deployment", {
      setName: { label: "Base", id: "s1" },
      year: ["2024"],
    });
    expect(a).not.toBeNull();
    expect(a).toBe(b);
  });

  test("array order is part of the request", () => {
    expect(fetchCacheKey("bsc", "options", "deployment", { v: ["a", "b"] })).not.toBe(
      fetchCacheKey("bsc", "options", "deployment", { v: ["b", "a"] }),
    );
  });

  test("side, kind and domain each partition the key", () => {
    const request = { set: "x" };
    const keys = new Set([
      fetchCacheKey("bsc", "checklist", "deployment", request),
      fetchCacheKey("sportlots", "checklist", "deployment", request),
      fetchCacheKey("bsc", "options", "deployment", request),
      fetchCacheKey("bsc", "checklist", "ns:user-a", request),
    ]);
    expect(keys.size).toBe(4);
  });

  test("a key over MAX_REQUEST_KEY_CHARS is not cached, and the warning names no request content", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const secretish = "q".repeat(MAX_REQUEST_KEY_CHARS);
    expect(fetchCacheKey("bsc", "checklist", "deployment", { secretish })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toContain("qqqq");
  });

  test("a key at the cap is kept", () => {
    const envelope = canonicalJson({ domain: "d", kind: "options", request: "", side: "bsc" });
    const request = "r".repeat(MAX_REQUEST_KEY_CHARS - envelope.length);
    const key = fetchCacheKey("bsc", "options", "d", request);
    expect(key).not.toBeNull();
    expect(key!.length).toBe(MAX_REQUEST_KEY_CHARS);
  });

  test("a request that cannot be serialised is not cached", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(fetchCacheKey("bsc", "checklist", "deployment", cyclic)).toBeNull();
    expect(fetchCacheKey("bsc", "checklist", "deployment", { n: BigInt(1) })).toBeNull();
  });

  test("a chunk's worst-case UTF-8 size stays under the asserted byte ceiling", () => {
    expect(CHUNK_CHARS * 3).toBeLessThanOrEqual(MAX_CHUNK_BYTES);
  });
});
