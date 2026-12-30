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

/** Everything a browser could act on, wherever it is in the output. */
function active(svg: string): string[] {
  const found: string[] = [];
  if (/<[^>]*[\s"'/]on[a-z]+\s*=/i.test(svg)) found.push("handler");
  if (/<(?:[\w-]+:)?(?:script|foreignobject|iframe|embed|object|handler|listener)\b/i.test(svg)) {
    found.push("element");
  }
  if (/script\s*:|data:|vbscript|&#(?!9;|10;|13;)/i.test(svg)) found.push("scheme");
  if (/https?:/i.test(svg.replace(/ xmlns(:xlink)?="[^"]*"/g, ""))) found.push("outside");
  if (/@import|\\/.test(svg)) found.push("css");
  return found;
}

/** Cleaned to something inert, or refused: either is an answer, letting it through is not. */
function inert(svg: string): boolean {
  let out: string;
  try {
    out = sanitizeSvg(svg);
  } catch {
    return true;
  }
  return active(out).length === 0;
}

const SVG = 'xmlns="http://www.w3.org/2000/svg"';
const XLINK = 'xmlns:xlink="http://www.w3.org/1999/xlink"';

describe("sanitizeSvg: ways round a pattern", () => {
  it.each([
    ["a handler after a slash", `<svg/onload=alert(1) ${SVG}></svg>`],
    ["a quoted handler after a slash", `<svg/onload="alert(1)" ${SVG}></svg>`],
    ["a handler straight after a quote", `<svg ${SVG} id="a"onload="alert(1)"></svg>`],
    [
      "a script put together by the removal",
      wrap("<scr<script></script>ipt>alert(1)</scr<script></script>ipt>"),
    ],
    [
      "a script under a prefix",
      `<svg ${SVG} xmlns:s="http://www.w3.org/2000/svg"><s:script>alert(1)</s:script></svg>`,
    ],
    [
      "an HTML script under a prefix",
      `<svg ${SVG} xmlns:h="http://www.w3.org/1999/xhtml"><h:script>alert(1)</h:script></svg>`,
    ],
    [
      "a prefix bound again below",
      wrap('<g xmlns:s="http://www.w3.org/2000/svg"><s:script>alert(1)</s:script></g>'),
    ],
    [
      "an animated link, its scheme in character references",
      wrap(
        '<a><animate attributeName="href" values="java&#115;cript:alert(1)"/><text>t</text></a>',
      ),
    ],
    [
      "a set link",
      `<svg ${SVG} ${XLINK}><a><set attributeName="xlink:href" to="javascript:alert(1)"/></a></svg>`,
    ],
    ["a set handler", wrap('<set attributeName="onmouseover" to="alert(1)"/>')],
    ["a handler on an animation", wrap('<animate attributeName="x" onbegin="alert(1)"/>')],
    ["a link in character references", wrap('<a href="java&#x73;cript:alert(1)">t</a>')],
    ["a link with a tab in it", wrap('<a href="java&#9;script:alert(1)">t</a>')],
    ["a data link", wrap('<use href="data:image/svg+xml;base64,PHN2Zz4=#x"/>')],
    ["an outside use", wrap('<use href="https://evil.example/x.svg#a"/>')],
    [
      "a link under another prefix",
      `<svg ${SVG} xmlns:x="http://www.w3.org/1999/xlink"><a x:href="javascript:alert(1)">t</a></svg>`,
    ],
    ["an outside base", `<svg ${SVG} xml:base="https://evil.example/"><use href="#a"/></svg>`],
    ["a paint fetched from outside", wrap('<rect fill="url(https://evil.example/#a)"/>')],
    ["a paint with an escaped url", wrap('<rect fill="u\\72l(https://evil.example/#a)"/>')],
    ["a style that fetches", wrap('<rect style="background:url(//evil.example/a)"/>')],
    ["an image-set", wrap(`<rect style="background:image-set('https://evil.example/a' 1x)"/>`)],
    ["a stylesheet that imports", wrap('<style>@import "https://evil.example/a.css";</style>')],
    [
      "an import split by a comment",
      wrap('<style>@im/**/port "https://evil.example/a.css";</style>'),
    ],
    [
      "a stylesheet processing instruction",
      `<?xml-stylesheet href="https://e.example/a"?>${wrap("")}`,
    ],
    ["a script in CDATA", wrap("<desc><![CDATA[</desc><script>alert(1)</script>]]></desc>")],
    ["a script in an upper-case tag", wrap("<SCRIPT>alert(1)</SCRIPT>")],
    ["a frame in an iframe", wrap('<iframe srcdoc="&lt;script>alert(1)&lt;/script>"/>')],
    ["HTML in a title", wrap("<title><style>&lt;/style>&lt;img onerror=alert(1)></style></title>")],
    ["an event listener", wrap('<handler type="text/javascript">alert(1)</handler>')],
  ])("%s", (_name, svg) => {
    expect(inert(svg)).toBe(true);
  });

  it("writes text as text, whatever it spells", () => {
    const out = sanitizeSvg(wrap("<text>&lt;script&gt;alert(1)&lt;/script&gt; &amp;amp;</text>"));
    expect(out).toContain("<text>&lt;script&gt;alert(1)&lt;/script&gt; &amp;amp;</text>");
  });

  it("is settled: cleaning what it wrote changes nothing", () => {
    const once = sanitizeSvg(
      wrap('<style>.a{fill:url(#g)}</style><g class="a"><text x="1"> a &amp; b </text></g>'),
    );
    expect(sanitizeSvg(once)).toBe(once);
  });
});

describe("sanitizeSvg: what cannot be read is refused", () => {
  it.each([
    ["a tag left open", `<svg ${SVG}><g></svg>`],
    ["a document cut short", `<svg ${SVG}><path d="M0 0"`],
    ["a value without quotes", `<svg ${SVG} width=24></svg>`],
    ["an attribute given twice", `<svg ${SVG} id="a" id="b"></svg>`],
    ["two roots", `<svg ${SVG}/><svg ${SVG}/>`],
    ["text outside the root", `hello <svg ${SVG}/>`],
    ["another root around it", `<html><svg ${SVG}/></html>`],
    ["an svg of another namespace", '<svg xmlns="http://www.w3.org/1999/xhtml"/>'],
    ["nesting without end", `<svg ${SVG}>${"<g>".repeat(300)}${"</g>".repeat(300)}</svg>`],
  ])("%s", (_name, svg) => {
    expect(() => sanitizeSvg(svg)).toThrow(
      expect.objectContaining({ messageKey: "media.file_is_not_a_valid_svg" }),
    );
  });
});

describe("sanitizeSvg: an ordinary icon looks the same", () => {
  it("keeps gradients, use, clips, filters and transforms as they were", () => {
    const body =
      '<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" x2="24" ' +
      'gradientTransform="rotate(45 12 12)"><stop offset="0" stop-color="#fff"/>' +
      '<stop offset="100%" style="stop-color:rgb(0, 0, 0);stop-opacity:.5"/></linearGradient>' +
      '<clipPath id="c"><path d="M0 0h24v24H0z"/></clipPath>' +
      '<filter id="f"><feGaussianBlur stdDeviation="2"/></filter></defs>' +
      '<g clip-path="url(#c)" filter="url(#f)"><use href="#c" transform="translate(1 2)"/>' +
      '<circle cx="5" cy="5" r="3" fill="url(\'#g\')"/></g>' +
      '<circle r="2"><animate attributeName="r" values="2;4;2" dur="1s" repeatCount="indefinite"/>' +
      '<animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="1s"/></circle>';
    expect(sanitizeSvg(wrap(body))).toContain(`viewBox="0 0 24 24">${body}</svg>`);
  });

  it("keeps a stylesheet's colours and takes out what it fetches", () => {
    const out = sanitizeSvg(
      wrap(
        "<style>/* tool */@import url('https://fonts.example/css?a;b');" +
          "@font-face{font-family:X;src:url(https://fonts.example/x.woff)}" +
          ".cls-1{fill:#c8102e}.cls-2{fill:url(#g)}@media (prefers-color-scheme: dark){.cls-1{fill:#fff}}" +
          '</style><path class="cls-1" d="M0 0"/>',
      ),
    );
    expect(out).toContain(
      "<style>.cls-1{fill:#c8102e}.cls-2{fill:url(#g)}@media (prefers-color-scheme: dark){.cls-1{fill:#fff}}</style>",
    );
    expect(out).toContain('class="cls-1"');
  });

  it("reads a drawing tool's file: a declaration, its own namespaces, a prefix for SVG itself", () => {
    const out = sanitizeSvg(
      `\ufeff<?xml version="1.0" encoding="UTF-8"?>\n<!-- tool -->\n<svg:svg xmlns:svg="http://www.w3.org/2000/svg" ` +
        'xmlns:i="http://www.inkscape.org/namespaces/inkscape" i:version="1" width="24">' +
        '<i:namedview><i:grid/></i:namedview><svg:metadata>m</svg:metadata><svg:path d="M0 0" i:label="x"/></svg:svg>\n',
    );
    expect(out).toBe(`<svg ${SVG} ${XLINK} width="24"><path d="M0 0"/></svg>`);
  });

  it("answers a hostile half megabyte in good time", () => {
    const started = performance.now();
    for (const css of ['@import"a"', "/*", "a", "url(#", "@charset ", "@font-face{", "@media("]) {
      const text = css.repeat(Math.floor((MAX_SVG_BYTES - 200) / css.length));
      inert(wrap(`<style>${text}</style>`));
      inert(wrap(`<rect fill="${text.replaceAll('"', "")}"/>`));
    }
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
