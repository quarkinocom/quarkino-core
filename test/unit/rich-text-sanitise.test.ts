import { describe, expect, it } from "vitest";
import { validateFieldValue } from "../../src/services/fields/validate.js";
import { sanitizeRichText } from "../../src/services/fields/rich-text.js";

/**
 * A `richtext` value keeps prose and loses everything that runs (#1285,
 * BUG-CONTENT-01). The cases are the ones OWASP's XSS filter-evasion sheet
 * opens with, and the allow-list's own edges.
 */

describe("sanitizeRichText (#1285)", () => {
  it.each([
    ["a script, with its content", "<p>a<script>alert(1)</script>b</p>", "<p>ab</p>"],
    ["an event handler", '<p onclick="x()" onmouseover="y()">a</p>', "<p>a</p>"],
    ["a javascript: link", '<a href="javascript:alert(1)">a</a>', "<a>a</a>"],
    ["an entity-encoded javascript: link", '<a href="jav&#x09;ascript:alert(1)">a</a>', "<a>a</a>"],
    ["a data: image", '<img src="data:image/svg+xml,<svg onload=alert(1)>">', "<img />"],
    ["an iframe", '<iframe src="https://example.test"></iframe><p>a</p>', "<p>a</p>"],
    ["a style element, with its content", "<style>p{}</style><p>a</p>", "<p>a</p>"],
    ["a form and its inputs", '<form action="/x"><input name="a"></form>', ""],
    ["an svg", "<svg><script>alert(1)</script></svg>", ""],
    [
      "a style beyond alignment",
      '<p style="position:fixed;text-align:right">a</p>',
      '<p style="text-align:right">a</p>',
    ],
    ["an html comment", "<p>a<!-- <script>alert(1)</script> --></p>", "<p>a</p>"],
  ])("removes %s", (_name, input, output) => {
    expect(sanitizeRichText(input)).toBe(output);
  });

  it.each([
    "<h2>Title</h2><p>Some <strong>bold</strong>, <em>italic</em> and <del>gone</del><ins>new</ins>.</p>",
    '<ul><li>one</li></ul><ol start="3"><li>three</li></ol><blockquote><p>q</p></blockquote>',
    '<table><thead><tr><th scope="col">h</th></tr></thead><tbody><tr><td colspan="2">d</td></tr></tbody></table>',
    '<p><a href="https://example.test/" target="_blank" rel="noopener">l</a> <a href="mailto:a@example.test">m</a> <a href="/relative">r</a></p>',
    '<figure><img src="https://cdn.example.test/a.png" alt="A" width="10" height="5" /><figcaption>c</figcaption></figure>',
    '<p class="lead" dir="rtl" lang="fa" style="text-align:center">متن</p>',
    "<pre><code>const a = 1 &lt; 2;</code></pre>",
    " <p>hi</p> ",
    "plain text, no markup",
  ])("keeps allowed markup exactly: %s", (html) => {
    expect(sanitizeRichText(html)).toBe(html);
  });

  it("is idempotent: cleaning a cleaned value changes nothing", () => {
    const dirty =
      '<p onclick="x" style="color:red;text-align:left">a<script>b</script><a href="javascript:c">d</a></p>';
    const once = sanitizeRichText(dirty);
    expect(sanitizeRichText(once)).toBe(once);
  });

  it("is what the registry stores for a richtext field, and the length counts the stored value", () => {
    const spec = {
      key: "body",
      label: "Body",
      type: "richtext",
      required: false,
      config: { maxLength: 12 },
      strictness: "coercing" as const,
      onEmpty: "null" as const,
    };
    // Twelve characters once the script is gone, so it fits.
    expect(validateFieldValue(spec, "<p>abcde</p><script>x</script>")).toEqual({
      ok: true,
      value: "<p>abcde</p>",
    });
  });
});
