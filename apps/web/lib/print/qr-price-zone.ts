/**
 * NEO-831 — how big a clear square the price sticker's centre may take.
 *
 * The dollar amount sits in the middle of the code, on a square of cleared
 * modules, and a scanner rebuilds what is under it from the Reed-Solomon
 * correction codewords. Each of the code's RS blocks can repair only so many
 * codewords, and the clear square hits the blocks unevenly (codewords are
 * interleaved across blocks). So the square is sized from the code's real
 * structure: the largest odd side whose worst block uses no more than `BUDGET`
 * of its correction capacity, leaving the rest as headroom for a scuffed or
 * blurred print. A bigger code (more modules) takes a bigger square, a higher
 * level (H) a smaller one.
 *
 * Ported unchanged in logic from the NEO-831 sticker test sheet's `build.mjs`
 * (`structure`, `zoneLoad`, `pickZone`), the build the printed sheet came from.
 * That script reads the RS table out of `node_modules`; production cannot, so
 * the table is a typed constant for versions 1-10 at levels Q and H, checked
 * against `qrcode-generator`'s own table in the unit test.
 */

import { qrModuleCount } from "@/components/modules/QrCode/qr-code-svg";

/** A zone may use at most this share of each RS block's correction capacity. */
const BUDGET = 0.5;
/** The QR's quiet zone in modules, as `QrCodeSvg` and the order sticker draw it. */
const MARGIN = 2;

export type PriceZoneEc = "Q" | "H";

/** `[blockCount, totalCodewords, dataCodewords, ...]` per QR version 1-10, as `qrcode-generator`'s RS table lays it out. */
export const RS_BLOCK_ROWS: Record<PriceZoneEc, readonly (readonly number[])[]> = {
  Q: [
    [1, 26, 13],
    [1, 44, 22],
    [2, 35, 17],
    [2, 50, 24],
    [2, 33, 15, 2, 34, 16],
    [4, 43, 19],
    [2, 32, 14, 4, 33, 15],
    [4, 40, 18, 2, 41, 19],
    [4, 36, 16, 4, 37, 17],
    [6, 43, 19, 2, 44, 20],
  ],
  H: [
    [1, 26, 9],
    [1, 44, 16],
    [2, 35, 13],
    [4, 25, 9],
    [2, 33, 11, 2, 34, 12],
    [4, 43, 15],
    [4, 39, 13, 1, 40, 14],
    [4, 40, 14, 2, 41, 15],
    [4, 36, 12, 4, 37, 13],
    [6, 43, 15, 2, 44, 16],
  ],
};

/** Alignment pattern centre coordinates per version 2-10. */
const ALIGN: Record<number, readonly number[]> = {
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
};

export const MAX_ZONE_VERSION = RS_BLOCK_ROWS.Q.length;

interface Block {
  total: number;
  data: number;
}

function rsBlocks(version: number, ec: PriceZoneEc): Block[] {
  const row = RS_BLOCK_ROWS[ec][version - 1];
  const blocks: Block[] = [];
  for (let i = 0; i < row.length; i += 3) for (let j = 0; j < row[i]; j++) blocks.push({ total: row[i + 1], data: row[i + 2] });
  return blocks;
}

interface Structure {
  size: number;
  fn: boolean[][];
  cw: number[][];
  seq: number[];
  blocks: Block[];
}

/** Which module belongs to which codeword and RS block, for one version and level. */
export function structure(version: number, ec: PriceZoneEc): Structure {
  const size = 17 + 4 * version;
  const fn = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const mark = (r0: number, r1: number, c0: number, c1: number) => {
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (r >= 0 && c >= 0 && r < size && c < size) fn[r][c] = true;
  };
  mark(0, 8, 0, 8);
  mark(0, 8, size - 8, size - 1);
  mark(size - 8, size - 1, 0, 8); // finders, separators, format, dark module
  mark(6, 6, 0, size - 1);
  mark(0, size - 1, 6, 6); // timing
  const pos = ALIGN[version] ?? [];
  for (const r of pos)
    for (const c of pos) {
      const last = pos[pos.length - 1];
      if ((r === 6 && c === 6) || (r === 6 && c === last) || (r === last && c === 6)) continue;
      mark(r - 2, r + 2, c - 2, c + 2);
    }
  if (version >= 7) {
    mark(0, 5, size - 11, size - 9);
    mark(size - 11, size - 9, 0, 5);
  }
  const blocks = rsBlocks(version, ec);
  const seq: number[] = []; // stream position -> block index
  const maxData = Math.max(...blocks.map((b) => b.data));
  const maxEc = Math.max(...blocks.map((b) => b.total - b.data));
  for (let i = 0; i < maxData; i++) blocks.forEach((b, k) => { if (i < b.data) seq.push(k); });
  for (let i = 0; i < maxEc; i++) blocks.forEach((b, k) => { if (i < b.total - b.data) seq.push(k); });
  const cw = Array.from({ length: size }, () => new Array<number>(size).fill(-1));
  let idx = 0;
  let up = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const row = up ? size - 1 - i : i;
      for (const c of [col, col - 1]) {
        if (!fn[row][c]) {
          cw[row][c] = Math.floor(idx / 8);
          idx++;
        }
      }
    }
    up = !up;
  }
  if (Math.floor(idx / 8) !== seq.length) throw new Error(`placement mismatch v${version}: ${Math.floor(idx / 8)} vs ${seq.length}`);
  return { size, fn, cw, seq, blocks };
}

/** The share of correction capacity the worst RS block uses when a centred m x m square is cleared. */
export function zoneLoad(st: Structure, m: number): { worst: number; total: number; fnInside: number } {
  const lo = (st.size - m) / 2;
  const hi = lo + m - 1;
  const hit = st.blocks.map(() => new Set<number>());
  let fnInside = 0;
  for (let r = lo; r <= hi; r++) {
    for (let c = lo; c <= hi; c++) {
      if (st.fn[r][c]) fnInside++;
      const k = st.cw[r][c];
      if (k < 0) continue;
      hit[st.seq[k]].add(k);
    }
  }
  const ratios = st.blocks.map((b, i) => hit[i].size / Math.floor((b.total - b.data) / 2));
  return { worst: Math.max(...ratios), total: hit.reduce((a, s) => a + s.size, 0), fnInside };
}

/** The largest odd clear side, in modules (3 at the least), within the budget for this version and level. */
export function pickZone(version: number, ec: PriceZoneEc): number {
  const st = structure(version, ec);
  let best = 3;
  for (let m = 3; m <= st.size - 17; m += 2) {
    if (zoneLoad(st, m).worst <= BUDGET) best = m;
    else break;
  }
  return best;
}

export interface PriceZone {
  /** The QR version (1-10) the link needs at this level. */
  version: number;
  /** The code's modules a side, quiet zone excluded. */
  count: number;
  /** The clear square's side in modules. */
  zoneModules: number;
  /** What `QrCodeSvg` takes as `centerImageSize` to clear exactly `zoneModules` (`(m - 1 + 0.02) / count`). */
  centerImageSize: number;
}

/** The clear square for a link at a level, from the code's real size. Versions above 10 have no table (a sticker's link never needs them). */
export function priceZoneModules(url: string, ec: PriceZoneEc): PriceZone {
  const count = qrModuleCount({ data: url, margin: MARGIN, errorCorrectionLevel: ec }) - MARGIN * 2;
  const version = (count - 17) / 4;
  if (version > MAX_ZONE_VERSION) throw new Error(`price sticker link needs QR version ${version}; sizing covers 1-${MAX_ZONE_VERSION}`);
  const zoneModules = pickZone(version, ec);
  return { version, count, zoneModules, centerImageSize: centerImageSize(zoneModules, count) };
}

/** `centerImageSize` for an m-module clear square: the cleared span is (m - 1) module pitches plus a hair, so exactly m centres fall inside. */
export function centerImageSize(zoneModules: number, count: number): number {
  return (zoneModules - 1 + 0.02) / count;
}
