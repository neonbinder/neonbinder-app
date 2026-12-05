/**
 * NEO-381 — an image's pixel size, read from its header. Pure: no I/O, no
 * decode, nothing env-dependent, so a mutation, an action and a test can all
 * call it.
 *
 * Reads the two formats NB stores photos in:
 *   - JPEG: the first start-of-frame segment (SOF0 baseline, SOF1 extended
 *     sequential, SOF2 progressive). Any other frame type (lossless,
 *     arithmetic, hierarchical) is not a photo a browser draws, so it fails.
 *   - WebP: the first chunk after the RIFF header, `VP8 ` (lossy), `VP8L`
 *     (lossless) or `VP8X` (extended, its canvas size).
 *
 * Fails closed: anything it can't read with certainty (truncated, a marker
 * out of place, a zero side, an unknown chunk) is `null`, never a guess.
 */

export type ImageFormat = "jpeg" | "webp";
export type ImageDimensions = { format: ImageFormat; width: number; height: number };

/** The JPEG start-of-frame markers read: baseline, extended sequential, progressive. */
const JPEG_SOF_MARKERS: ReadonlySet<number> = new Set([0xc0, 0xc1, 0xc2]);

function u16be(bytes: Uint8Array, at: number): number {
  return (bytes[at] << 8) | bytes[at + 1];
}

function u16le(bytes: Uint8Array, at: number): number {
  return bytes[at] | (bytes[at + 1] << 8);
}

function u24le(bytes: Uint8Array, at: number): number {
  return bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[at + i]);
  return out;
}

function sized(format: ImageFormat, width: number, height: number): ImageDimensions | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return null;
  return { format, width, height };
}

function jpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  let at = 2; // past SOI (FF D8)
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    // Fill bytes: any number of 0xFF before the marker code.
    while (at < bytes.length && bytes[at] === 0xff) at++;
    if (at >= bytes.length) return null;
    const marker = bytes[at];
    at++;
    // Standalone markers carry no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    // End of image, or the scan begins, before any frame header: not readable.
    if (marker === 0xd9 || marker === 0xda || marker === 0xd8) return null;
    if (at + 2 > bytes.length) return null;
    const length = u16be(bytes, at);
    if (length < 2 || at + length > bytes.length) return null;
    if (JPEG_SOF_MARKERS.has(marker)) {
      // length(2) precision(1) height(2) width(2)
      if (length < 7) return null;
      return sized("jpeg", u16be(bytes, at + 5), u16be(bytes, at + 3));
    }
    // Any other frame type is a JPEG this reader does not take.
    if (marker >= 0xc3 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return null;
    at += length;
  }
  return null;
}

function webpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 30) return null;
  if (ascii(bytes, 8, 4) !== "WEBP") return null;
  const chunk = ascii(bytes, 12, 4);
  const chunkSize = bytes[16] | (bytes[17] << 8) | (bytes[18] << 16) | (bytes[19] << 24);
  if (chunkSize < 0 || 20 + chunkSize > bytes.length) return null;
  const data = 20;
  if (chunk === "VP8 ") {
    if (chunkSize < 10) return null;
    // Frame tag (3 bytes): bit 0 clear is a key frame, the only kind a still carries.
    if ((bytes[data] & 0x01) !== 0) return null;
    if (bytes[data + 3] !== 0x9d || bytes[data + 4] !== 0x01 || bytes[data + 5] !== 0x2a) return null;
    return sized("webp", u16le(bytes, data + 6) & 0x3fff, u16le(bytes, data + 8) & 0x3fff);
  }
  if (chunk === "VP8L") {
    if (chunkSize < 5 || bytes[data] !== 0x2f) return null;
    const b0 = bytes[data + 1];
    const b1 = bytes[data + 2];
    const b2 = bytes[data + 3];
    const b3 = bytes[data + 4];
    // The version (top 3 bits of the 32-bit field) is always 0.
    if ((b3 & 0xe0) !== 0) return null;
    const width = 1 + (b0 | ((b1 & 0x3f) << 8));
    const height = 1 + ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
    return sized("webp", width, height);
  }
  if (chunk === "VP8X") {
    if (chunkSize < 10) return null;
    return sized("webp", 1 + u24le(bytes, data + 4), 1 + u24le(bytes, data + 7));
  }
  return null;
}

/**
 * The image's format and pixel size from its header, or null when the bytes
 * aren't a JPEG or WebP this can read with certainty.
 */
export function imageDimensions(input: Uint8Array | ArrayBuffer): ImageDimensions | null {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return jpegDimensions(bytes);
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF") return webpDimensions(bytes);
  return null;
}

/** The longer of an image's two sides. */
export function longEdgeOf(size: { width: number; height: number }): number {
  return Math.max(size.width, size.height);
}
