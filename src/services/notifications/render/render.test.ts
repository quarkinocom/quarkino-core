import { describe, expect, it } from "vitest";
import { collectPlaceholders, interpolate } from "./interpolate.js";
import { sanitizeTemplateBody } from "./sanitize.js";
import { assertTemplateVariables, findUndeclaredVariables } from "./validate.js";
import { renderEmailMessage } from "./index.js";
import { renderForContract } from "./for-contract.js";

describe("interpolate (M10 T10.5)", () => {
  it("substitutes declared placeholders", () => {
    expect(interpolate("Hi {{firstName}}", { firstName: "Ada" })).toBe("Hi Ada");
    expect(interpolate("{{ a }} and {{b}}", { a: "1", b: "2" })).toBe("1 and 2");
  });

  it("HTML-escapes values in escape mode so a value can't inject markup", () => {
    const out = interpolate("<p>{{name}}</p>", { name: "<script>x()</script>" }, { escape: true });
    expect(out).toBe("<p>&lt;script&gt;x()&lt;/script&gt;</p>");
    // raw mode leaves the value unescaped (subject / plain text)
    expect(interpolate("{{name}}", { name: "A & B" })).toBe("A & B");
  });

  it("🔴 F-626: a typed line break becomes <br> in the HTML part only, after escaping", () => {
    const value = "one\r\ntwo <b>\nthree";
    expect(interpolate("<p>{{v}}</p>", { v: value }, { escape: true })).toBe(
      "<p>one<br>two &lt;b&gt;<br>three</p>",
    );
    // The text part keeps its newlines and nothing else.
    expect(interpolate("{{v}}", { v: value }, { escape: false })).toBe(value);
    // Inside <pre> they already show.
    expect(interpolate("<pre>{{v}}</pre><p>{{v}}</p>", { v: "a\nb" }, { escape: true })).toBe(
      "<pre>a\nb</pre><p>a<br>b</p>",
    );
  });

  it("leaves a missing variable as a visible marker (not blank)", () => {
    expect(interpolate("Hi {{missing}}", {})).toBe("Hi {{missing}}");
  });

  it("collects distinct placeholder names", () => {
    expect(collectPlaceholders("{{a}} {{b}} {{a}}").sort()).toEqual(["a", "b"]);
  });
});

describe("sanitizeTemplateBody (M10 T10.5)", () => {
  it("strips script tags and event-handler attributes", () => {
    const dirty = '<p onclick="steal()">hi</p><script>evil()</script>';
    const clean = sanitizeTemplateBody(dirty);
    expect(clean).toContain("<p>hi</p>");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("<script>");
    expect(clean).not.toContain("evil()");
  });

  it("drops javascript: URLs but keeps http/https/mailto", () => {
    expect(sanitizeTemplateBody('<a href="javascript:alert(1)">x</a>')).not.toContain(
      "javascript:",
    );
    expect(sanitizeTemplateBody('<a href="https://ok.com">x</a>')).toContain("https://ok.com");
  });

  it("🔴 #155: keeps tel: links, as the rich-text sanitiser does", () => {
    expect(sanitizeTemplateBody('<a href="tel:+982112345678">Call us</a>')).toContain(
      'href="tel:+982112345678"',
    );
    expect(sanitizeTemplateBody('<a href="sms:+982112345678">x</a>')).not.toContain("sms:");
  });

  it("preserves {{var}} placeholders inside an href (link survives sanitizing)", () => {
    const clean = sanitizeTemplateBody('<a href="{{confirmUrl}}">Confirm</a>');
    expect(clean).toContain("{{confirmUrl}}");
    expect(clean).toContain("Confirm");
  });
});

describe("template variable validation (M10 T10.5)", () => {
  it("flags placeholders not in the declared variable list", () => {
    expect(findUndeclaredVariables("{{a}}", "{{b}} {{c}}", ["a", "b"])).toEqual(["c"]);
  });

  it("assert throws on an undeclared variable and passes when all declared", () => {
    // The message is keyed (M27); the offending variable travels as the
    // `undeclared` param rather than baked into the instance message.
    let caught: { messageKey?: string; messageParams?: Record<string, unknown> } | undefined;
    try {
      assertTemplateVariables("{{ok}}", "<p>{{secret}}</p>", ["ok"]);
    } catch (e) {
      caught = e as { messageKey?: string; messageParams?: Record<string, unknown> };
    }
    expect(caught?.messageKey).toBe("notification.template_undeclared_vars");
    expect(String(caught?.messageParams?.undeclared)).toContain("secret");
    expect(() => assertTemplateVariables("{{ok}}", "<p>{{ok}}</p>", ["ok"])).not.toThrow();
  });
});

describe("renderEmailMessage (M10 T10.5)", () => {
  it("wraps the escaped body in the branded shell and derives subject + text", () => {
    const msg = renderEmailMessage(
      { subject: "Order {{orderNumber}}", body: "<p>Hello {{name}}</p>" },
      { orderNumber: "ORD-1", name: "Ada" },
    );
    expect(msg.subject).toBe("Order ORD-1");
    expect(msg.html).toContain("<!doctype html>");
    expect(msg.html).toContain("</html>"); // wrapped in the shell (#1275: no attached logo)
    expect(msg.html).toContain("<p>Hello Ada</p>");
    expect(msg.text).toBe("Hello Ada"); // tags stripped for the text part
  });

  it("escapes an injected value in the HTML part", () => {
    const msg = renderEmailMessage({ subject: "s", body: "<p>{{v}}</p>" }, { v: "<b>x</b>" });
    expect(msg.html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(msg.html).not.toContain("<b>x</b>");
  });
});

describe("the text made from a body", () => {
  const body =
    "<p>Write &amp;lt;b&amp;gt; for &lt;b&gt;, &amp;amp; for &amp;.</p><p>Bye&nbsp;now</p>";
  const template = { subject: "s", body };

  it("🔴 reads an entity once: an escaped entity stays the text it is", () => {
    const lines = "Write &lt;b&gt; for <b>, &amp; for &.\nBye now";
    expect(renderEmailMessage(template, {}).text).toBe(lines);
    expect(renderForContract(template, {}, { contract: "text", to: "+1" })).toMatchObject({
      text: lines.replaceAll("\n", " "),
    });
    expect(renderForContract(template, {}, { contract: "chat", to: "1" })).toMatchObject({
      text: lines,
    });
  });
});
