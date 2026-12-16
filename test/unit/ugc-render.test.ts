import { describe, expect, it } from "vitest";
import { renderBody } from "../../src/services/ugc/ugc-render.js";

// T24.3 — body rendering + sanitization (D8: no injection ever reaches bodyHtml).

describe("renderBody (T24.3)", () => {
  it("strips <script>, <iframe>, on* handlers, and javascript: URLs", () => {
    const dirty =
      '<p>hi</p><script>alert(1)</script><iframe src="x"></iframe>' +
      '<img src=x onerror="alert(1)"><a href="javascript:alert(1)">x</a>';
    const { bodyHtml } = renderBody(dirty, "html");
    expect(bodyHtml).not.toContain("<script");
    expect(bodyHtml).not.toContain("<iframe");
    expect(bodyHtml).not.toContain("onerror");
    expect(bodyHtml).not.toContain("javascript:");
    expect(bodyHtml).toContain("<p>hi</p>");
  });

  it("renders markdown (bold/link/list) into safe HTML with hardened anchors", () => {
    const { bodyHtml, bodyFormat } = renderBody(
      "**bold** and [link](https://example.com)\n\n- one\n- two",
      "markdown",
    );
    expect(bodyFormat).toBe("markdown");
    expect(bodyHtml).toContain("<strong>bold</strong>");
    expect(bodyHtml).toContain('href="https://example.com"');
    expect(bodyHtml).toContain('rel="nofollow noopener noreferrer"');
    expect(bodyHtml).toContain("<li>one</li>");
  });

  it("escapes plain text and keeps line breaks, dropping any markup", () => {
    const { bodyHtml, bodyFormat } = renderBody("a < b & c\nsecond <b>x</b>", "plain");
    expect(bodyFormat).toBe("plain");
    expect(bodyHtml).toContain("&amp;");
    expect(bodyHtml).toContain("&lt;");
    expect(bodyHtml).toContain("<br />");
    expect(bodyHtml).not.toContain("<b>x</b>"); // markup in plain text is inert
  });

  it("defaults an unknown format to plain (safe)", () => {
    expect(renderBody("x", "weird").bodyFormat).toBe("plain");
  });
});
