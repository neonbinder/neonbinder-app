import { describe, expect, it } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { photosOfRow } from "./convexStore";

/** NEO-481 — a `photosOf` row's pending edits land on the side they belong to. */
const copyId = "c1" as Id<"collectionCopies">;
const photoId = "p1" as Id<"collectionCopyPhotos">;
const urls = { imageUrl: "i", thumbUrl: "t", photoId: "live1" as Id<"collectionCopyPhotos"> };

describe("photosOfRow", () => {
  it("puts each side's edit in flight on that side, and nothing on the other", () => {
    const photos = photosOfRow({
      copyId,
      front: urls,
      back: urls,
      edits: [{ photoId, side: "back", status: "failed", error: "No luck.", turns: 1, crop: null, requestedAt: 1 }],
    });
    expect(photos.front).toEqual(urls);
    // NEO-988: the edit's row id comes through, so an Auto crop can be followed by it.
    expect(photos.back).toEqual({
      ...urls,
      pending: { status: "failed", edit: { turns: 1, crop: null }, error: "No luck.", photoId },
    });
  });

  it("marks an Auto crop, so its failure offers no Try again (NEO-988)", () => {
    const photos = photosOfRow({
      copyId,
      front: urls,
      edits: [{ photoId, side: "front", status: "rendering", turns: 0, crop: null, requestedAt: 1, auto: true }],
    });
    expect(photos.front?.pending).toEqual({ status: "rendering", edit: { turns: 0, crop: null }, auto: true, photoId });
  });

  it("each side carries its live photo's row id, which a landed Auto crop is known by (NEO-988)", () => {
    const other = { ...urls, photoId: "live2" as Id<"collectionCopyPhotos"> };
    const photos = photosOfRow({ copyId, front: urls, back: other });
    expect([photos.front?.photoId, photos.back?.photoId]).toEqual(["live1", "live2"]);
  });

  it("a side with no photo stays absent", () => {
    expect(photosOfRow({ copyId, front: urls })).toEqual({ front: urls });
  });
});
