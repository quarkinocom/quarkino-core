import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_ERROR_CORRECTION,
  DEFAULT_MARGIN,
  DEFAULT_MODULE_SIZE,
  MAX_MODULE_SIZE,
  qrSvgFor,
  shortLinkPublicUrl,
} from "../../src/services/seo/short-link-qr.js";
import { withoutComments as stripComments } from "../endpoint/_meta/org-scope-predicates.js";

/**
 * QR codes for short links (M65 T65.4, #498).
 *
 * 🔴 **What this file deliberately does NOT do is assert the picture.** A QR
 * code with a subtle encoding bug still looks like a QR code — it renders, it
 * has finder patterns, and it does not scan. Every assertion here is about the
 * things this repository actually decides: the format, the bounds, the quiet
 * zone, the URL it encodes, and determinism.
 *
 * The encoding itself is the pinned library's claim, not ours, and the pin is
 * how that claim stays true across a deploy — see `short-link-qr.ts`.
 */

/** Pull the module grid back out of the SVG, so the shape can be asserted. */
function sideOf(svg: string): number {
  const match = /viewBox="0 0 (\d+) \1"/.exec(svg);
  return match ? Number(match[1]) : -1;
}

describe("the SVG", () => {
  const url = "https://shop.example/s/abc123";

  it("is a vector document, not a raster in a wrapper (AC 1)", () => {
    const { svg } = qrSvgFor(url);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    // A code on a box is scaled by whoever lays out the box.
    expect(svg).not.toContain("data:image");
    expect(svg).not.toContain("<image");
  });

  it("draws one path rather than a thousand rectangles", () => {
    const { svg } = qrSvgFor(url);
    // One selectable object in a layout program, and a fraction of the bytes.
    expect(svg.match(/<path/g)).toHaveLength(1);
    expect(svg).not.toContain("<rect x=");
  });

  it("paints the quiet zone rather than leaving it transparent", () => {
    // A code placed on a dark panel with no white ground is a code that does
    // not read; the contrast is not the layout's job to remember.
    expect(qrSvgFor(url).svg).toContain('fill="#ffffff"');
  });

  it("turns off antialiasing at the module boundaries", () => {
    // Grey edges are what makes a small printed code fail to scan.
    expect(qrSvgFor(url).svg).toContain('shape-rendering="crispEdges"');
  });

  it("🔒 embeds no remote reference — the picture is the file (AC 2)", () => {
    const { svg } = qrSvgFor(url);
    // The ONE absolute URL in the document is the SVG namespace, which is an
    // identifier rather than an address and is never fetched.
    expect(svg.match(/https?:\/\/[^"']+/g)).toEqual(["http://www.w3.org/2000/svg"]);
    // A document that referenced an image service would render a code that
    // stops existing when somebody else's contract does.
    expect(svg).not.toContain("<image");
    expect(svg).not.toContain("xlink:href");
  });

  it("🔒 asserts the GENERATOR is local, not just its output (AC 2)", () => {
    // The output test above cannot see a module that fetches the matrix and
    // then draws it locally. This one reads the source: nothing on this path
    // may reach the network, because a third-party image service would be told
    // every short link — including the long unguessable ones that exist
    // precisely because their targets are not public.
    const source = readFileSync(
      new URL("../../src/services/seo/short-link-qr.ts", import.meta.url),
      "utf8",
    );
    const code = stripComments(source);
    for (const reach of ["fetch(", "http.request", "https.request", "axios", "node-fetch"]) {
      expect(code, `${reach} must not appear on the QR path`).not.toContain(reach);
    }
  });
});

describe("the declared bounds (AC 3)", () => {
  const url = "https://shop.example/s/abc123";

  it("defaults to a level and a size somebody can print", () => {
    const result = qrSvgFor(url);
    expect(result.errorCorrection).toBe(DEFAULT_ERROR_CORRECTION);
    expect(result.moduleSize).toBe(DEFAULT_MODULE_SIZE);
    expect(result.margin).toBe(DEFAULT_MARGIN);
  });

  it("honours every error-correction level", () => {
    for (const level of ["L", "M", "Q", "H"] as const) {
      expect(qrSvgFor(url, { errorCorrection: level }).errorCorrection).toBe(level);
    }
  });

  it("grows the code as the correction level rises", () => {
    // More redundancy costs data capacity, so the same URL needs more modules.
    // Not a preference — it is why the level is choosable at all.
    expect(qrSvgFor(url, { errorCorrection: "H" }).moduleCount).toBeGreaterThan(
      qrSvgFor(url, { errorCorrection: "L" }).moduleCount,
    );
  });

  it("scales by the module size", () => {
    const small = qrSvgFor(url, { moduleSize: 4 });
    const large = qrSvgFor(url, { moduleSize: 8 });
    expect(sideOf(large.svg)).toBe(sideOf(small.svg) * 2);
  });

  it("clamps rather than refusing an out-of-range size", () => {
    // A module size of ten thousand is a denial of service written as a query
    // parameter; a size of zero is a picture with no picture in it.
    expect(qrSvgFor(url, { moduleSize: 10_000 }).moduleSize).toBe(MAX_MODULE_SIZE);
    expect(qrSvgFor(url, { moduleSize: 0 }).moduleSize).toBe(1);
    expect(qrSvgFor(url, { moduleSize: Number.NaN }).moduleSize).toBe(DEFAULT_MODULE_SIZE);
  });

  it("lets a layout with its own white space ask for no quiet zone", () => {
    const bare = qrSvgFor(url, { margin: 0 });
    expect(bare.margin).toBe(0);
    expect(sideOf(bare.svg)).toBe(bare.moduleCount * bare.moduleSize);
  });

  it("falls back to the default level for a value that is not one", () => {
    expect(qrSvgFor(url, { errorCorrection: "Z" as never }).errorCorrection).toBe(
      DEFAULT_ERROR_CORRECTION,
    );
  });
});

describe("AC 6 — the same link produces the same code", () => {
  it("is a pure function of the URL and the options", () => {
    const a = qrSvgFor("https://shop.example/s/abc123", { moduleSize: 6, errorCorrection: "Q" });
    const b = qrSvgFor("https://shop.example/s/abc123", { moduleSize: 6, errorCorrection: "Q" });
    // Byte-identical, which is what makes the response cacheable and what makes
    // a reprint match the boxes already in the warehouse.
    expect(a.svg).toBe(b.svg);
  });

  it("changes when the URL does", () => {
    expect(qrSvgFor("https://shop.example/s/aaa").svg).not.toBe(
      qrSvgFor("https://shop.example/s/bbb").svg,
    );
  });
});

describe("the URL a code encodes (AC 4)", () => {
  it("is built from the configured storefront address", () => {
    expect(shortLinkPublicUrl("https://shop.example", "abc123")).toBe(
      "https://shop.example/s/abc123",
    );
  });

  it("does not double the slash when the setting carries one", () => {
    expect(shortLinkPublicUrl("https://shop.example/", "abc123")).toBe(
      "https://shop.example/s/abc123",
    );
  });
});
