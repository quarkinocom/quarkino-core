import qrcode from "qrcode-generator";

/**
 * A QR code for a short link, as a vector (M65 T65.4, #498).
 *
 * For print and packaging, which for a physical-goods business is a real
 * channel — and the reason the output is SVG rather than PNG: a code that goes
 * on a box is scaled by whoever lays out the box, and a raster resampled up is
 * a code that stops scanning at the size somebody actually needed.
 *
 * ## 🔒 AC 2 — the generator is LOCAL, and this is where that is decided
 *
 * A QR endpoint that calls a third-party image service does two things nobody
 * asked for: it discloses **every short link** to that service — including the
 * long unguessable ones that exist precisely because their targets are not
 * public — and it puts an availability dependency behind printed material that
 * will outlive the contract. So the encoding happens in this process, and there
 * is no network call on this path at all.
 *
 * ## Why a dependency rather than an implementation
 *
 * `qrcode-generator` is MIT, has **no dependencies of its own**, and is pinned
 * to an exact version rather than a range — see below for why the pin matters
 * more here than usual.
 *
 * Writing the encoder by hand was the alternative and it is the worse one, for
 * a reason specific to this format: a QR code with a subtle Reed-Solomon bug
 * still LOOKS like a QR code. It renders, it has finder patterns, it passes any
 * test asserting its shape — and it does not scan. Verifying an encoder
 * properly means decoding its output, which means writing a decoder, which
 * would be a second implementation of the same misunderstanding. A library that
 * has been read by scanners for a decade carries a correctness argument no test
 * written here could match.
 *
 * ## 🔴 The version is pinned EXACTLY, and that is about print
 *
 * The matrix a QR encoder produces is deterministic but not canonical: mask
 * selection and version choice are implementation decisions, and a patch
 * release is entitled to change them. Both codes would scan. They would not be
 * the same picture — and the picture is on ten thousand boxes. So the pin is
 * what makes AC 6 true across a deploy, not just within one.
 */

/** The error-correction levels the spec defines, weakest to strongest. */
export const ERROR_CORRECTION_LEVELS = ["L", "M", "Q", "H"] as const;

export type ErrorCorrection = (typeof ERROR_CORRECTION_LEVELS)[number];

/**
 * `M` by default — 15% recoverable.
 *
 * `L` is too little for anything that will be printed on a curved surface or
 * partially covered by a hand, and `H` costs a third of the data capacity for
 * redundancy a paper label rarely needs. `M` is what print houses ask for when
 * nobody specifies, and every level stays available because packaging on a
 * bottle and a poster on a wall are different jobs.
 */
export const DEFAULT_ERROR_CORRECTION: ErrorCorrection = "M";

/** How many SVG units one module is drawn at. Bounded — see `qrSvgFor`. */
export const MIN_MODULE_SIZE = 1;
export const MAX_MODULE_SIZE = 64;
export const DEFAULT_MODULE_SIZE = 8;

/**
 * The quiet zone, in modules.
 *
 * Four is the spec's minimum and it is not decoration: a code printed hard
 * against artwork is a code a scanner cannot find the edge of. It is bounded
 * rather than fixed because a layout with its own white space does not need
 * ours, and zero is a legitimate answer for somebody who knows that.
 */
export const MIN_MARGIN = 0;
export const MAX_MARGIN = 16;
export const DEFAULT_MARGIN = 4;

export interface QrOptions {
  errorCorrection?: ErrorCorrection;
  /** SVG units per module. */
  moduleSize?: number;
  /** Quiet zone, in modules. */
  margin?: number;
}

export interface QrResult {
  svg: string;
  /** Modules per side, excluding the quiet zone — the code's "version" made visible. */
  moduleCount: number;
  errorCorrection: ErrorCorrection;
  moduleSize: number;
  margin: number;
}

function clamp(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Encode a URL as an SVG QR code.
 *
 * The type number is `0` — "choose the smallest version that fits" — because
 * the caller knows what they are encoding and should not have to know the
 * spec's capacity tables to ask for it.
 *
 * ## One `<path>`, not one `<rect>` per module
 *
 * A 33×33 code is a thousand modules, and a thousand `<rect>` elements is a
 * file a layout program opens slowly and a designer cannot select. One path
 * with a thousand subpaths is the same picture in a fraction of the bytes, and
 * it arrives in Illustrator as a single object — which is what somebody
 * laying out a box actually wants.
 *
 * `shape-rendering="crispEdges"` is what stops a renderer antialiasing the
 * module boundaries into grey, which is exactly the thing that makes a small
 * printed code fail to scan.
 */
export function qrSvgFor(url: string, options: QrOptions = {}): QrResult {
  const errorCorrection = ERROR_CORRECTION_LEVELS.includes(
    options.errorCorrection as ErrorCorrection,
  )
    ? (options.errorCorrection as ErrorCorrection)
    : DEFAULT_ERROR_CORRECTION;
  const moduleSize = clamp(
    options.moduleSize,
    MIN_MODULE_SIZE,
    MAX_MODULE_SIZE,
    DEFAULT_MODULE_SIZE,
  );
  const margin = clamp(options.margin, MIN_MARGIN, MAX_MARGIN, DEFAULT_MARGIN);

  const code = qrcode(0, errorCorrection);
  code.addData(url);
  code.make();

  const moduleCount = code.getModuleCount();
  const side = (moduleCount + margin * 2) * moduleSize;

  const parts: string[] = [];
  for (let row = 0; row < moduleCount; row += 1) {
    for (let column = 0; column < moduleCount; column += 1) {
      if (!code.isDark(row, column)) continue;
      const x = (column + margin) * moduleSize;
      const y = (row + margin) * moduleSize;
      parts.push(`M${x} ${y}h${moduleSize}v${moduleSize}h-${moduleSize}z`);
    }
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" ` +
    `width="${side}" height="${side}" shape-rendering="crispEdges">` +
    // The quiet zone has to be DRAWN. A transparent background means the code
    // sits on whatever is behind it, and a scanner needs the contrast — a code
    // placed on a dark panel with no white ground is a code that does not read.
    `<rect width="${side}" height="${side}" fill="#ffffff"/>` +
    `<path d="${parts.join("")}" fill="#000000"/>` +
    `</svg>`;

  return { svg, moduleCount, errorCorrection, moduleSize, margin };
}

/**
 * The public URL a short link's code encodes.
 *
 * Built from the instance's configured storefront address (#712), never from
 * the request's own host: a code generated while somebody happened to be on a
 * staging hostname is a code that points at staging, printed on a box.
 *
 * ⚠️ The storefront address is still INSTANCE-WIDE. #712 made it a setting an
 * operator can change without a deployment, and deliberately left the
 * per-organisation override off, because no public request can resolve an
 * organisation from its host yet. So an instance serving two storefronts would
 * print both their codes against one address — which is a limitation of the
 * setting rather than of this endpoint, and is stated here so nobody looks for
 * it in the QR code.
 */
export function shortLinkPublicUrl(storefrontUrl: string, key: string): string {
  const origin = storefrontUrl.trim().replace(/\/+$/, "");
  return `${origin}/s/${key}`;
}
