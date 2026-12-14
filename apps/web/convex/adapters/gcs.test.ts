/**
 * NEO-427 — the two storage reads the photo attach makes (`adapters/gcs.ts`): a
 * missing object is an answer, an oversized one is refused without fetching it
 * whole, and any other failure stays a failure, because it says nothing about
 * whether the object is there.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { objectExists, readObjectWithin, uploadProfilePhoto } from "./gcs";

let objects: Map<string, Buffer>;
let failure: Error | undefined;
let ranges: Array<{ bucket: string; name: string; start?: number; end?: number }>;

vi.mock("@google-cloud/storage", () => {
  class FakeStorage {
    bucket(bucketName: string) {
      return {
        file: (name: string) => ({
          async download(options: { start?: number; end?: number }) {
            ranges.push({ bucket: bucketName, name, ...options });
            if (failure) throw failure;
            const bytes = objects.get(name);
            if (!bytes) throw Object.assign(new Error("No such object"), { code: 404 });
            return [bytes.subarray(options.start, options.end === undefined ? undefined : options.end + 1)];
          },
          async exists() {
            if (failure) throw failure;
            return [objects.has(name)];
          },
        }),
      };
    }
  }
  return { Storage: FakeStorage };
});

type BlobEntry = { url: string; pathname: string };
let putCalls: Array<{ path: string; options: Record<string, unknown> }>;
let listCalls: Array<{ prefix?: string; cursor?: string }>;
let delCalls: string[][];
let stored: BlobEntry[];
let putError: Error | undefined;
let delError: Error | undefined;
let listIgnoresPrefix = false;

vi.mock("@vercel/blob", () => ({
  put: async (path: string, _body: unknown, options: Record<string, unknown>) => {
    putCalls.push({ path, options });
    if (putError) throw putError;
    const blob = { url: `https://blob.test/${path.replace(/\.(\w+)$/, "-RAND.$1")}`, pathname: path.replace(/\.(\w+)$/, "-RAND.$1") };
    stored.push(blob);
    return blob;
  },
  list: async (options: { prefix?: string; cursor?: string }) => {
    listCalls.push(options);
    const all = listIgnoresPrefix ? stored : stored.filter((b) => b.pathname.startsWith(options.prefix ?? ""));
    // Two per page, to exercise paging.
    const start = options.cursor ? Number(options.cursor) : 0;
    const blobs = all.slice(start, start + 2);
    const hasMore = start + 2 < all.length;
    return { blobs, hasMore, cursor: hasMore ? String(start + 2) : undefined };
  },
  del: async (urls: string[]) => {
    delCalls.push(urls);
    if (delError) throw delError;
  },
}));

const forbidden = () => Object.assign(new Error("forbidden"), { code: 403 });

beforeEach(() => {
  objects = new Map();
  failure = undefined;
  ranges = [];
  putCalls = [];
  listCalls = [];
  delCalls = [];
  stored = [];
  putError = undefined;
  delError = undefined;
  listIgnoresPrefix = false;
  vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS_B64", Buffer.from("{}").toString("base64"));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("readObjectWithin", () => {
  test("returns the bytes, asking for no more than one past the cap", async () => {
    objects.set("a.jpg", Buffer.from("abcd"));
    const bytes = await readObjectWithin("scans", "a.jpg", 10);
    expect(Buffer.from(bytes!).toString()).toBe("abcd");
    expect(ranges).toEqual([{ bucket: "scans", name: "a.jpg", start: 0, end: 10 }]);
  });

  test("an object of exactly the cap is within it", async () => {
    objects.set("a.jpg", Buffer.from("abcd"));
    expect(await readObjectWithin("scans", "a.jpg", 4)).not.toBeNull();
  });

  test("an object over the cap gives null", async () => {
    objects.set("a.jpg", Buffer.from("abcde"));
    expect(await readObjectWithin("scans", "a.jpg", 4)).toBeNull();
  });

  test("a 404 gives null", async () => {
    expect(await readObjectWithin("scans", "missing.jpg", 4)).toBeNull();
  });

  test("a 403 throws: it says nothing about whether the object is there", async () => {
    failure = forbidden();
    await expect(readObjectWithin("scans", "a.jpg", 4)).rejects.toThrow("forbidden");
  });

  test("a failure with no code throws", async () => {
    failure = new Error("socket hang up");
    await expect(readObjectWithin("scans", "a.jpg", 4)).rejects.toThrow("socket hang up");
  });
});

describe("objectExists", () => {
  test("true when the object is there", async () => {
    objects.set("a.jpg", Buffer.from("abcd"));
    expect(await objectExists("scans", "a.jpg")).toBe(true);
  });

  test("false when it is not", async () => {
    expect(await objectExists("scans", "missing.jpg")).toBe(false);
  });

  test("a 403 throws", async () => {
    failure = forbidden();
    await expect(objectExists("scans", "a.jpg")).rejects.toThrow("forbidden");
  });
});

describe("uploadProfilePhoto", () => {
  const image = `data:image/png;base64,${Buffer.from("png").toString("base64")}`;
  const run = (
    userId: string | null = "user_a",
    storedPhotoUrl: string | null = null,
    kind?: "photo" | "qrLogo",
    storedQrLogoUrl: string | null = null,
  ) =>
    (uploadProfilePhoto as unknown as {
      _handler: (
        c: unknown,
        a: { imageBase64: string; kind?: "photo" | "qrLogo" },
      ) => Promise<{ success: boolean; imageUrl?: string; message: string }>;
    })._handler(
      {
        auth: { getUserIdentity: async () => (userId ? { subject: userId } : null) },
        runQuery: async () => ({ photoUrl: storedPhotoUrl, qrLogoUrl: storedQrLogoUrl }),
      },
      { imageBase64: image, ...(kind ? { kind } : {}) },
    );

  beforeEach(() => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "token");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("puts under the user's prefix with a random suffix", async () => {
    const result = await run();
    expect(result.success).toBe(true);
    expect(putCalls).toHaveLength(1);
    expect(putCalls[0].path).toBe("profile-photos/user_a/profile-photo.png");
    expect(putCalls[0].options).toMatchObject({ access: "public", addRandomSuffix: true });
    expect(result.imageUrl).toBe("https://blob.test/profile-photos/user_a/profile-photo-RAND.png");
  });

  test("deletes the user's old blobs, keeps the new one, lists only the user's own prefix", async () => {
    stored.push(
      { url: "https://blob.test/old1", pathname: "profile-photos/user_a/old1.png" },
      { url: "https://blob.test/old2", pathname: "profile-photos/user_a/old2.jpeg" },
      { url: "https://blob.test/old3", pathname: "profile-photos/user_a/old3.png" },
      { url: "https://blob.test/other", pathname: "profile-photos/user_b/photo.png" },
    );
    const result = await run();
    expect(result.success).toBe(true);
    expect(listCalls.every((c) => c.prefix === "profile-photos/user_a/")).toBe(true);
    expect(listCalls.length).toBeGreaterThan(1);
    expect(delCalls).toEqual([["https://blob.test/old1", "https://blob.test/old2", "https://blob.test/old3"]]);
  });

  test("never deletes another user's blob, even when the listing returns one (user_a vs user_ab)", async () => {
    listIgnoresPrefix = true;
    stored.push(
      { url: "https://blob.test/a-old", pathname: "profile-photos/user_a/old.png" },
      { url: "https://blob.test/ab-old1", pathname: "profile-photos/user_ab/old1.png" },
      { url: "https://blob.test/ab-old2", pathname: "profile-photos/user_ab/old2.png" },
      { url: "https://blob.test/a-stored", pathname: "profile-photos/user_a/stored.png" },
    );
    const result = await run("user_a", "https://blob.test/a-stored");
    expect(result.success).toBe(true);
    expect(listCalls.every((c) => c.prefix === "profile-photos/user_a/")).toBe(true);
    expect(delCalls).toEqual([["https://blob.test/a-old"]]);
  });

  test("keeps the photo the profile currently points at, and the new one", async () => {
    stored.push(
      { url: "https://blob.test/old1", pathname: "profile-photos/user_a/old1.png" },
      { url: "https://blob.test/current", pathname: "profile-photos/user_a/current.png" },
    );
    const result = await run("user_a", "https://blob.test/current");
    expect(result.success).toBe(true);
    expect(delCalls).toEqual([["https://blob.test/old1"]]);
    expect(delCalls.flat()).not.toContain("https://blob.test/current");
    expect(delCalls.flat()).not.toContain(result.imageUrl);
  });

  test("a failed lookup of the stored photo deletes nothing and the upload still succeeds", async () => {
    stored.push({ url: "https://blob.test/old1", pathname: "profile-photos/user_a/old1.png" });
    const result = await (uploadProfilePhoto as unknown as {
      _handler: (c: unknown, a: { imageBase64: string }) => Promise<{ success: boolean }>;
    })._handler(
      {
        auth: { getUserIdentity: async () => ({ subject: "user_a" }) },
        runQuery: async () => {
          throw new Error("lookup boom");
        },
      },
      { imageBase64: image },
    );
    expect(result.success).toBe(true);
    expect(delCalls).toEqual([]);
  });

  test("with nothing older, deletes nothing", async () => {
    await run();
    expect(delCalls).toEqual([]);
  });

  test("a failed delete is logged and the upload still succeeds", async () => {
    stored.push({ url: "https://blob.test/old1", pathname: "profile-photos/user_a/old1.png" });
    delError = new Error("delete boom");
    const result = await run();
    expect(result.success).toBe(true);
    expect(result.imageUrl).toContain("profile-photo-RAND.png");
    expect(console.error).toHaveBeenCalled();
  });

  test("a provider error gives a plain message and keeps the detail in the log", async () => {
    putError = new Error("Vercel Blob: This blob already exists, use `allowOverwrite: true`");
    const result = await run();
    expect(result).toEqual({ success: false, message: "Couldn't upload that photo. Try again." });
    expect(console.error).toHaveBeenCalledWith(expect.any(String), putError);
    expect(delCalls).toEqual([]);
  });

  describe("kind: qrLogo (NEO-810)", () => {
    test("puts under the user's qr-logos prefix with a random suffix", async () => {
      const result = await run("user_a", null, "qrLogo");
      expect(result.success).toBe(true);
      expect(putCalls[0].path).toBe("qr-logos/user_a/qr-logo.png");
      expect(putCalls[0].options).toMatchObject({ access: "public", addRandomSuffix: true });
      expect(result.imageUrl).toBe("https://blob.test/qr-logos/user_a/qr-logo-RAND.png");
    });

    test("lists only the caller's own qr-logos prefix, keeps the stored QR logo and the new one", async () => {
      listIgnoresPrefix = true;
      stored.push(
        { url: "https://blob.test/q-old", pathname: "qr-logos/user_a/old.png" },
        { url: "https://blob.test/q-current", pathname: "qr-logos/user_a/current.png" },
        { url: "https://blob.test/qb-old", pathname: "qr-logos/user_ab/old.png" },
        { url: "https://blob.test/p-old", pathname: "profile-photos/user_a/old.png" },
      );
      const result = await run("user_a", "https://blob.test/p-old", "qrLogo", "https://blob.test/q-current");
      expect(result.success).toBe(true);
      expect(listCalls.every((c) => c.prefix === "qr-logos/user_a/")).toBe(true);
      expect(delCalls).toEqual([["https://blob.test/q-old"]]);
    });

    test("a photo upload never deletes a QR logo, and a QR logo upload never deletes a photo", async () => {
      listIgnoresPrefix = true;
      stored.push(
        { url: "https://blob.test/q-1", pathname: "qr-logos/user_a/one.png" },
        { url: "https://blob.test/p-1", pathname: "profile-photos/user_a/one.png" },
      );
      await run("user_a", null, "photo");
      expect(delCalls).toEqual([["https://blob.test/p-1"]]);
      delCalls.length = 0;
      await run("user_a", null, "qrLogo");
      expect(delCalls).toEqual([["https://blob.test/q-1"]]);
    });

    test("a provider error gives the same plain message", async () => {
      putError = new Error("boom");
      const result = await run("user_a", null, "qrLogo");
      expect(result).toEqual({ success: false, message: "Couldn't upload that photo. Try again." });
    });
  });
});
