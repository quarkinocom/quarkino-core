import { readFileSync } from "node:fs";

/**
 * What the vendored fonts can actually draw (T62.5, #316).
 *
 * Typst does not fail on a glyph no font covers — it drops it, exit 0, no
 * warning — and PDF text extraction reads the ToUnicode map, so an extracted
 * text compares EQUAL even when the page shows tofu. Measured in this runtime
 * against typst 0.15.1 before this module was written. Neither the process
 * exit code nor AC 3's extraction can therefore see a missing glyph, and a
 * fiscal document with a buyer's name silently half-drawn is exactly the
 * failure a renderer must refuse to produce.
 *
 * So coverage is checked HERE, before Typst runs, against what the font FILES
 * claim: the cmap tables of the vendored faces, read directly (formats 4 and
 * 12 — what every Noto ships). A codepoint outside that union — and outside
 * the baseline the compiler's own embedded Latin faces are known to carry —
 * refuses the render, naming the character. This is also the integrity guard
 * for the font files themselves: an impostor face under the vendored name
 * claims the wrong ranges and every Persian render refuses at once.
 */

interface Range {
  start: number;
  end: number;
}

function u16(buf: Buffer, at: number): number {
  return buf.readUInt16BE(at);
}
function u32(buf: Buffer, at: number): number {
  return buf.readUInt32BE(at);
}

/** The [start, end] codepoint ranges one TrueType/OpenType file claims. */
function cmapRanges(file: Buffer): Range[] {
  const numTables = u16(file, 4);
  let cmapOffset = -1;
  for (let i = 0; i < numTables; i += 1) {
    const at = 12 + i * 16;
    if (file.toString("latin1", at, at + 4) === "cmap") {
      cmapOffset = u32(file, at + 8);
      break;
    }
  }
  if (cmapOffset < 0) throw new Error("font has no cmap table");

  // Prefer a full-Unicode subtable (format 12), else the BMP one (format 4).
  const subtables = u16(file, cmapOffset + 2);
  let best = -1;
  let bestFormat = -1;
  for (let i = 0; i < subtables; i += 1) {
    const at = cmapOffset + 4 + i * 8;
    const platform = u16(file, at);
    const encoding = u16(file, at + 2);
    const offset = cmapOffset + u32(file, at + 4);
    const format = u16(file, offset);
    const unicode = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10));
    if (!unicode) continue;
    if (format === 12 && bestFormat !== 12) {
      best = offset;
      bestFormat = 12;
    } else if (format === 4 && bestFormat < 0) {
      best = offset;
      bestFormat = 4;
    }
  }
  if (best < 0) throw new Error("font has no unicode cmap subtable");

  const ranges: Range[] = [];
  if (bestFormat === 12) {
    const groups = u32(file, best + 12);
    for (let i = 0; i < groups; i += 1) {
      const at = best + 16 + i * 12;
      ranges.push({ start: u32(file, at), end: u32(file, at + 4) });
    }
  } else {
    const segCount = u16(file, best + 6) / 2;
    const endsAt = best + 14;
    const startsAt = endsAt + segCount * 2 + 2;
    for (let i = 0; i < segCount; i += 1) {
      const start = u16(file, startsAt + i * 2);
      const end = u16(file, endsAt + i * 2);
      if (start === 0xffff && end === 0xffff) continue; // the required sentinel
      ranges.push({ start, end });
    }
  }
  return ranges;
}

/**
 * Codepoints the compiler's EMBEDDED faces are relied on for (Libertinus and
 * friends, compiled into the sha256-pinned binary): printable ASCII, Latin-1,
 * general punctuation, and the euro sign. Deliberately narrow — anything
 * beyond it must be claimed by a vendored font file, not by belief.
 */
const EMBEDDED_BASELINE: readonly Range[] = [
  { start: 0x20, end: 0x7e },
  { start: 0xa0, end: 0xff },
  { start: 0x2010, end: 0x2027 }, // dashes, quotes, bullet, ellipsis
  { start: 0x20ac, end: 0x20ac }, // €
];

/** Invisible codepoints that need no glyph: controls, format marks, spaces. */
function needsNoGlyph(cp: number): boolean {
  if (cp < 0x20 || cp === 0x7f) return true;
  if (cp >= 0x2000 && cp <= 0x200f) return true; // spaces + zero-widths + marks
  if (cp >= 0x2028 && cp <= 0x202f) return true; // separators, bidi embeds, NNBSP
  if (cp >= 0x2060 && cp <= 0x2064) return true;
  if (cp === 0x061c || cp === 0xfeff) return true; // Arabic letter mark, BOM
  return false;
}

export class FontCoverage {
  private readonly ranges: Range[];

  constructor(fontFiles: readonly string[]) {
    const all = [...EMBEDDED_BASELINE];
    for (const path of fontFiles) all.push(...cmapRanges(readFileSync(path)));
    all.sort((a, b) => a.start - b.start);
    // Merge, so `covers` can binary-search.
    const merged: Range[] = [];
    for (const range of all) {
      const last = merged[merged.length - 1];
      if (last && range.start <= last.end + 1) last.end = Math.max(last.end, range.end);
      else merged.push({ ...range });
    }
    this.ranges = merged;
  }

  covers(cp: number): boolean {
    if (needsNoGlyph(cp)) return true;
    let lo = 0;
    let hi = this.ranges.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const range = this.ranges[mid]!;
      if (cp < range.start) hi = mid - 1;
      else if (cp > range.end) lo = mid + 1;
      else return true;
    }
    return false;
  }

  /** The first character of `text` no available font can draw, or null. */
  firstUncovered(text: string): string | null {
    for (const ch of text) {
      if (!this.covers(ch.codePointAt(0)!)) return ch;
    }
    return null;
  }
}
