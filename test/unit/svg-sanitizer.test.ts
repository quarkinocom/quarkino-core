import { describe, expect, it } from "vitest";
import { isSvgMime, MAX_SVG_BYTES, sanitizeSvg } from "../../src/services/media/svg.js";

// T12.5 — SVG sanitizer allow/deny matrix.

const wrap = (inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${inner}</svg>`;

describe("isSvgMime", () => {
  it("recognizes svg mimetypes (with params) and rejects others", () => {
    expect(isSvgMime("image/svg+xml")).toBe(true);
    expect(isSvgMime("image/svg+xml; charset=utf-8")).toBe(true);
    expect(isSvgMime("IMAGE/SVG+XML")).toBe(true);
    expect(isSvgMime("image/png")).toBe(false);
    expect(isSvgMime("text/html")).toBe(false);
  });
});

describe("sanitizeSvg (T12.5)", () => {
  it("keeps benign markup incl. case-sensitive attributes", () => {
    const out = sanitizeSvg(wrap('<path d="M0 0h24v24H0z" fill="#c8102e"/>'));
    expect(out).toContain("viewBox"); // NOT lowercased
    expect(out).toContain("<path");
    expect(out).toContain("fill=");
  });

  it("strips <script> blocks", () => {
    const out = sanitizeSvg(wrap('<script>alert(1)</script><path d="M0 0"/>'));
    expect(out.toLowerCase()).not.toContain("<script");
    expect(out).toContain("<path");
  });

  it("strips <foreignObject>", () => {
    const out = sanitizeSvg(wrap("<foreignObject><body>x</body></foreignObject>"));
    expect(out.toLowerCase()).not.toContain("foreignobject");
  });

  it("strips inline event handlers", () => {
    const out = sanitizeSvg(
      wrap('<rect width="10" height="10" onload="alert(1)" onclick=\'x()\'/>'),
    );
    expect(out.toLowerCase()).not.toContain("onload");
    expect(out.toLowerCase()).not.toContain("onclick");
    expect(out).toContain("<rect");
  });

  it("drops external href/src but keeps same-document #fragment refs", () => {
    const out = sanitizeSvg(
      wrap(
        '<image href="https://evil.example/x.png"/>' +
          '<use xlink:href="#icon"/>' +
          '<a href="javascript:alert(1)">t</a>',
      ),
    );
    expect(out).not.toContain("evil.example");
    expect(out.toLowerCase()).not.toContain("javascript:");
    expect(out).toContain('xlink:href="#icon"'); // fragment ref preserved
  });

  it("rejects DOCTYPE / ENTITY declarations (XXE)", () => {
    const xxe = '<!DOCTYPE svg [<!ENTITY x "y">]>' + wrap("<path/>");
    expect(() => sanitizeSvg(xxe)).toThrow();
  });

  it("rejects a non-SVG payload", () => {
    expect(() => sanitizeSvg("<html><body>nope</body></html>")).toThrow();
  });

  it("rejects an oversize document", () => {
    const huge = wrap(`<path d="${"M0 0".repeat(MAX_SVG_BYTES)}"/>`);
    expect(() => sanitizeSvg(huge)).toThrow();
  });

  it("accepts a Buffer as well as a string", () => {
    const out = sanitizeSvg(Buffer.from(wrap('<circle r="5"/>'), "utf8"));
    expect(out).toContain("<circle");
  });
});
