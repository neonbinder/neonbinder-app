/**
 * NEO-381 — `imageDimensions` reads a stock photo's pixel size from its header
 * (`finishUpload` and `renderCatalogPhoto` refuse outside 500-1000 px with it).
 * The headers are built here byte by byte, so each case says exactly which
 * field it reads. It fails closed: anything it cannot read with certainty is
 * null, never a guess.
 */

import { describe, expect, test } from "vitest";
import { imageDimensions, longEdgeOf } from "./imageDimensions";

const be16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const le16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
const le24 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff];
const le32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** A JPEG segment: FF marker, then a big-endian length that counts itself. */
const segment = (marker: number, payload: number[]) => [0xff, marker, ...be16(payload.length + 2), ...payload];
/** An APP0 (JFIF) segment, as every camera JPEG opens with. */
const app0 = segment(0xe0, [...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
/** A quantisation table segment (DQT), which sits before the frame header. */
const dqt = segment(0xdb, [0, ...new Array(64).fill(1)]);
/** A start-of-frame payload: precision, height, width, one component. */
const sofPayload = (width: number, height: number) => [8, ...be16(height), ...be16(width), 1, 1, 0x11, 0];
const SOI = [0xff, 0xd8];
const sosAndEnd = [...segment(0xda, [1, 1, 0, 0, 0x3f, 0]), 0x12, 0x34, 0xff, 0xd9];

function jpeg(sofMarker: number, width: number, height: number, before: number[][] = [app0, dqt]): Uint8Array {
  return Uint8Array.from([...SOI, ...before.flat(), ...segment(sofMarker, sofPayload(width, height)), ...sosAndEnd]);
}

/** A RIFF/WEBP file with one chunk (padded to even, as the format says). */
function webp(fourcc: string, payload: number[], extraChunks: number[] = []): Uint8Array {
  const padded = payload.length % 2 === 1 ? [...payload, 0] : payload;
  const chunk = [...ascii(fourcc), ...le32(payload.length), ...padded];
  const body = [...ascii("WEBP"), ...chunk, ...extraChunks];
  return Uint8Array.from([...ascii("RIFF"), ...le32(body.length), ...body]);
}

/** A lossy (VP8) key frame: frame tag, start code 9D 01 2A, 14-bit width and height. */
function vp8Payload(width: number, height: number, frameTag = [0x50, 0x42, 0x00]): number[] {
  return [...frameTag, 0x9d, 0x01, 0x2a, ...le16(width), ...le16(height), ...new Array(10).fill(0)];
}

/** A lossless (VP8L) header: signature 0x2F, then width-1 and height-1 in 14 bits each, version 0. */
function vp8lPayload(width: number, height: number, version = 0): number[] {
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14) | ((version & 0x7) << 29);
  return [0x2f, ...le32(bits >>> 0), ...new Array(10).fill(0)];
}

/** An extended (VP8X) header: flags, 3 reserved bytes, canvas width-1 and height-1 in 24 bits each. */
function vp8xPayload(width: number, height: number): number[] {
  return [0x10, 0, 0, 0, ...le24(width - 1), ...le24(height - 1)];
}

describe("JPEG", () => {
  test("a baseline JPEG (SOF0) reads its width and height", () => {
    expect(imageDimensions(jpeg(0xc0, 1000, 750))).toEqual({ format: "jpeg", width: 1000, height: 750 });
  });

  test("a progressive JPEG (SOF2) reads the same way", () => {
    expect(imageDimensions(jpeg(0xc2, 640, 900))).toEqual({ format: "jpeg", width: 640, height: 900 });
  });

  test("an extended sequential JPEG (SOF1) is read too", () => {
    expect(imageDimensions(jpeg(0xc1, 512, 512))).toEqual({ format: "jpeg", width: 512, height: 512 });
  });

  test("the width and height are read the right way round (portrait card)", () => {
    const size = imageDimensions(jpeg(0xc0, 700, 1000));
    expect(size).toEqual({ format: "jpeg", width: 700, height: 1000 });
    expect(longEdgeOf(size!)).toBe(1000);
  });

  test("a DHT (C4) segment before the frame is skipped, not taken for a frame", () => {
    const dht = segment(0xc4, [0, ...new Array(16).fill(0)]);
    expect(imageDimensions(jpeg(0xc0, 800, 600, [app0, dht, dqt]))).toEqual({ format: "jpeg", width: 800, height: 600 });
  });

  test("fill bytes (extra FFs) before a marker are skipped", () => {
    const bytes = Uint8Array.from([...SOI, 0xff, 0xff, ...app0, 0xff, ...segment(0xc0, sofPayload(900, 600))]);
    expect(imageDimensions(bytes)).toEqual({ format: "jpeg", width: 900, height: 600 });
  });

  test("an ArrayBuffer is read like a Uint8Array", () => {
    const bytes = jpeg(0xc0, 1000, 600);
    expect(imageDimensions(bytes.buffer.slice(0) as ArrayBuffer)).toEqual({ format: "jpeg", width: 1000, height: 600 });
  });

  test.each([
    ["lossless (SOF3)", 0xc3],
    ["differential sequential (SOF5)", 0xc5],
    ["arithmetic (SOF9)", 0xc9],
    ["arithmetic progressive (SOF10)", 0xca],
  ])("a %s frame is not a photo a browser draws: null", (_name, marker) => {
    expect(imageDimensions(jpeg(marker, 800, 600))).toBeNull();
  });

  test("a scan that starts before any frame header: null", () => {
    const bytes = Uint8Array.from([...SOI, ...app0, ...sosAndEnd]);
    expect(imageDimensions(bytes)).toBeNull();
  });

  test("an end of image before any frame: null", () => {
    expect(imageDimensions(Uint8Array.from([...SOI, ...app0, 0xff, 0xd9]))).toBeNull();
  });

  test("a zero width or height: null", () => {
    expect(imageDimensions(jpeg(0xc0, 0, 600))).toBeNull();
    expect(imageDimensions(jpeg(0xc0, 800, 0))).toBeNull();
  });

  test("a byte that is not a marker where one should start: null", () => {
    const bytes = Uint8Array.from([...SOI, ...app0, 0x00, ...segment(0xc0, sofPayload(800, 600))]);
    expect(imageDimensions(bytes)).toBeNull();
  });

  test("a segment length running past the end: null", () => {
    const bytes = Uint8Array.from([...SOI, 0xff, 0xe0, 0x40, 0x00, 1, 2, 3]);
    expect(imageDimensions(bytes)).toBeNull();
  });

  test("a segment length under 2: null", () => {
    expect(imageDimensions(Uint8Array.from([...SOI, 0xff, 0xe0, 0x00, 0x01, ...segment(0xc0, sofPayload(800, 600))]))).toBeNull();
  });

  test("a frame header too short to hold the size: null", () => {
    const bytes = Uint8Array.from([...SOI, ...segment(0xc0, [8, 0x03])]);
    expect(imageDimensions(bytes)).toBeNull();
  });

  test("every truncation of a good JPEG short of its frame header is null, never a guess", () => {
    const whole = jpeg(0xc2, 1000, 700);
    const frameEnds = SOI.length + app0.length + dqt.length + segment(0xc2, sofPayload(1, 1)).length;
    for (let end = 0; end < frameEnds; end += 1) {
      expect(imageDimensions(whole.slice(0, end)), `cut at ${end}`).toBeNull();
    }
    expect(imageDimensions(whole.slice(0, frameEnds))).toEqual({ format: "jpeg", width: 1000, height: 700 });
  });

  test("a lone SOI or a stray FF D8 without a third FF: null", () => {
    expect(imageDimensions(Uint8Array.from([0xff, 0xd8]))).toBeNull();
    expect(imageDimensions(Uint8Array.from([0xff, 0xd8, 0x00, ...segment(0xc0, sofPayload(800, 600))]))).toBeNull();
  });
});

describe("WebP", () => {
  test("a lossy (VP8) WebP reads its 14-bit width and height", () => {
    expect(imageDimensions(webp("VP8 ", vp8Payload(1000, 700)))).toEqual({ format: "webp", width: 1000, height: 700 });
  });

  test("a lossy WebP's scale bits (top 2 of each 16) are not part of the size", () => {
    const payload = vp8Payload(800, 600);
    payload[7] |= 0xc0; // width's scale bits
    payload[9] |= 0x40; // height's scale bits
    expect(imageDimensions(webp("VP8 ", payload))).toEqual({ format: "webp", width: 800, height: 600 });
  });

  test("a lossless (VP8L) WebP reads its width-1 and height-1 fields", () => {
    expect(imageDimensions(webp("VP8L", vp8lPayload(1000, 750)))).toEqual({ format: "webp", width: 1000, height: 750 });
    expect(imageDimensions(webp("VP8L", vp8lPayload(1, 16384)))).toEqual({ format: "webp", width: 1, height: 16384 });
  });

  test("an extended (VP8X) WebP reads its canvas size", () => {
    const iccp = [...ascii("ICCP"), ...le32(4), 0, 0, 0, 0];
    expect(imageDimensions(webp("VP8X", vp8xPayload(1000, 640), iccp))).toEqual({ format: "webp", width: 1000, height: 640 });
  });

  test("an extended WebP's 24-bit size reaches past 16 bits", () => {
    expect(imageDimensions(webp("VP8X", vp8xPayload(70_000, 500)))).toEqual({ format: "webp", width: 70_000, height: 500 });
  });

  test("a lossy frame that is not a key frame: null", () => {
    expect(imageDimensions(webp("VP8 ", vp8Payload(800, 600, [0x51, 0x42, 0x00])))).toBeNull();
  });

  test("a lossy frame without the 9D 01 2A start code: null", () => {
    const payload = vp8Payload(800, 600);
    payload[4] = 0x02;
    expect(imageDimensions(webp("VP8 ", payload))).toBeNull();
  });

  test("a lossy WebP with a zero side: null", () => {
    expect(imageDimensions(webp("VP8 ", vp8Payload(0, 600)))).toBeNull();
  });

  test("a lossless WebP without its 0x2F signature, or with a version other than 0: null", () => {
    const payload = vp8lPayload(800, 600);
    payload[0] = 0x2e;
    expect(imageDimensions(webp("VP8L", payload))).toBeNull();
    expect(imageDimensions(webp("VP8L", vp8lPayload(800, 600, 1)))).toBeNull();
  });

  test("an unknown first chunk (ALPH, say): null", () => {
    expect(imageDimensions(webp("ALPH", vp8xPayload(800, 600).concat(new Array(10).fill(0))))).toBeNull();
  });

  test("RIFF that is not WEBP (a WAV, say): null", () => {
    const bytes = webp("VP8 ", vp8Payload(800, 600));
    bytes.set(ascii("WAVE"), 8);
    expect(imageDimensions(bytes)).toBeNull();
  });

  test("a chunk size running past the end: null", () => {
    const bytes = webp("VP8 ", vp8Payload(800, 600));
    bytes.set(le32(10_000), 16);
    expect(imageDimensions(bytes)).toBeNull();
  });

  test("a chunk size with the top bit set (negative as int32): null", () => {
    const bytes = webp("VP8 ", vp8Payload(800, 600));
    bytes.set(le32(0x80000000), 16);
    expect(imageDimensions(bytes)).toBeNull();
  });

  test("a chunk too small for its header: null, even with bytes after it", () => {
    const filler = [...ascii("JUNK"), ...le32(20), ...new Array(20).fill(0)];
    expect(imageDimensions(webp("VP8 ", vp8Payload(800, 600).slice(0, 9), filler))).toBeNull();
    expect(imageDimensions(webp("VP8X", vp8xPayload(800, 600).slice(0, 9), filler))).toBeNull();
    expect(imageDimensions(webp("VP8L", vp8lPayload(800, 600).slice(0, 4), filler))).toBeNull();
  });

  test("every truncation of a good WebP is null, never a guess", () => {
    for (const whole of [
      webp("VP8 ", vp8Payload(1000, 700)),
      webp("VP8L", vp8lPayload(1000, 700)),
      webp("VP8X", vp8xPayload(1000, 700), [...ascii("ICCP"), ...le32(12), ...new Array(12).fill(0)]),
    ]) {
      // The first chunk's declared size must fit, so any cut inside it is refused.
      const firstChunkEnds = 20 + (whole[16] | (whole[17] << 8));
      for (let end = 0; end < firstChunkEnds; end += 1) {
        expect(imageDimensions(whole.slice(0, end)), `cut at ${end}`).toBeNull();
      }
    }
  });
});

describe("neither format", () => {
  test.each([
    ["empty", []],
    ["a PNG", [0x89, ...ascii("PNG"), 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(30).fill(0)]],
    ["a GIF", [...ascii("GIF89a"), ...new Array(30).fill(0)]],
    ["text", ascii("<svg xmlns='http://www.w3.org/2000/svg'/>")],
  ])("%s: null", (_name, bytes) => {
    expect(imageDimensions(Uint8Array.from(bytes))).toBeNull();
  });
});

describe("longEdgeOf", () => {
  test("is the longer side, whichever it is", () => {
    expect(longEdgeOf({ width: 1000, height: 700 })).toBe(1000);
    expect(longEdgeOf({ width: 500, height: 999 })).toBe(999);
    expect(longEdgeOf({ width: 640, height: 640 })).toBe(640);
  });
});
