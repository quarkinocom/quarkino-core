import { describe, expect, it } from "vitest";
import {
  FALLBACK_BRAND_NAME,
  safeColor,
  safeFontStack,
  safeImageUrl,
  theme,
  type EmailBrand,
} from "../../../lib/email/theme.js";
import { renderEmailMessage } from "./index.js";
import { renderForContract } from "./for-contract.js";
import { shellLanguage, wrapEmailHtml } from "./wrap.js";

/**
 * The email shell wears the instance's brand, and nobody else's (#1275).
 *
 * Until #1275 every instance's mail carried one client's logo as an attached
 * `cid:` image and that client's storefront palette. The name was fixed in
 * #121; the rest was not, because a text scanner cannot read a PNG and a colour
 * is not a name.
 */

const BRAND: EmailBrand = {
  name: "Example Works",
  logoUrl: "https://api.example.test/media/7f7e3c1a-0000-4000-8000-000000000001",
  accentColor: "#0f766e",
  fontFamily: "Inter",
};

/** The previous shell's palette. None of it may come back. */
const RETIRED_PALETTE = ["#151412", "#C39E6F", "#CBC8C1", "#F3F2E7", "Cormorant", "Poppins"];

describe("the shell dresses in the instance's brand (#1275)", () => {
  it("links the instance's logo, and names it in the alt text", () => {
    const html = wrapEmailHtml("<p>Body</p>", { preview: "P", brand: BRAND });
    expect(html).toContain(`<img src="${BRAND.logoUrl}" alt="Example Works"`);
  });

  it("puts the instance's colour on the accent and its font in front of the stack", () => {
    const html = wrapEmailHtml("<p>Body</p>", { preview: "P", brand: BRAND });
    expect(html).toContain("border-top:4px solid #0f766e");
    expect(html).toContain(`font-family:'Inter', ${theme.fontStack}`);
  });

  it("writes the name as the header when there is no logo", () => {
    const html = wrapEmailHtml("<p>Body</p>", {
      preview: "P",
      brand: { ...BRAND, logoUrl: null },
    });
    expect(html).not.toContain("<img");
    expect(html).toMatch(/font-weight:bold;[^"]*">Example Works<\/div>/);
  });

  it("attaches nothing: no `cid:` reference survives in the markup", () => {
    for (const html of [
      wrapEmailHtml("<p>Body</p>", { preview: "P", brand: BRAND }),
      wrapEmailHtml("<p>Body</p>", { preview: "P" }),
    ]) {
      expect(html).not.toContain("cid:");
    }
  });

  it("carries none of the retired client palette, branded or not", () => {
    for (const html of [
      wrapEmailHtml("<p>Body</p>", { preview: "P", brand: BRAND }),
      wrapEmailHtml("<p>Body</p>", { preview: "P" }),
    ]) {
      for (const token of RETIRED_PALETTE) {
        expect(html.toLowerCase(), token).not.toContain(token.toLowerCase());
      }
    }
  });

  it("without a brand, is the neutral shell named from `siteName`, else the fallback", () => {
    const named = wrapEmailHtml("<p>Body</p>", { preview: "P", siteName: "Second Site" });
    expect(named).toContain("Second Site &middot;");
    expect(named).toContain(`border-top:4px solid ${theme.colors.accent}`);
    const unnamed = wrapEmailHtml("<p>Body</p>", { preview: "P" });
    expect(unnamed).toContain(`${FALLBACK_BRAND_NAME} &middot;`);
  });

  it("is one HTML document around the body", () => {
    const html = wrapEmailHtml("<p>Body</p>", { preview: "P", brand: BRAND });
    expect(html.match(/<!doctype html>/gi)).toHaveLength(1);
    expect(html).toContain("<p>Body</p>");
  });
});

describe("🔒 a setting reaches an attribute only in a safe shape (#1275)", () => {
  it.each([
    ["red", "not hex"],
    ["#12345", "five digits"],
    ["#fff;background:url(https://evil.test/x)", "a second declaration"],
    ['#fff" onload="x', "an attribute break-out"],
    ["", "empty"],
  ])("refuses the colour %j (%s) for the default", (value) => {
    expect(safeColor(value, theme.colors.accent)).toBe(theme.colors.accent);
    const html = wrapEmailHtml("", { preview: "P", brand: { ...BRAND, accentColor: value } });
    expect(html).toContain(`border-top:4px solid ${theme.colors.accent}`);
    expect(html).not.toContain("evil.test");
    expect(html).not.toContain("onload");
  });

  it("accepts three- and six-digit hex, trimmed", () => {
    expect(safeColor(" #ABC ", "#000")).toBe("#ABC");
    expect(safeColor("#0f766e", "#000")).toBe("#0f766e");
  });

  it.each([
    ["Inter'; color:red", "a quote and a declaration"],
    ['Inter" onload="x', "an attribute break-out"],
    ["url(https://evil.test/font)", "a function"],
    ["x".repeat(49), "longer than a family name"],
  ])("refuses the font %j (%s) for the stack alone", (value) => {
    expect(safeFontStack(value)).toBe(theme.fontStack);
  });

  it("accepts a plain family name, spaces and hyphens included", () => {
    expect(safeFontStack("Source Sans 3")).toBe(`'Source Sans 3', ${theme.fontStack}`);
    expect(safeFontStack("Noto-Sans")).toBe(`'Noto-Sans', ${theme.fontStack}`);
  });

  it.each([
    "javascript:alert(1)",
    "data:image/png;base64,AAAA",
    "/media/relative",
    "cid:brand-logo",
    "not a url",
  ])("refuses the logo URL %j, and falls back to the text header", (value) => {
    expect(safeImageUrl(value)).toBeNull();
    const html = wrapEmailHtml("", { preview: "P", brand: { ...BRAND, logoUrl: value } });
    expect(html).not.toContain("<img");
  });

  it("escapes the name and the preview wherever they land", () => {
    const html = wrapEmailHtml("", {
      preview: '<script>"x"</script>',
      brand: { ...BRAND, name: 'A & "B" <C>' },
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain('alt="A &amp; &quot;B&quot; &lt;C&gt;"');
  });
});

describe("the shell declares the language of the copy it wraps (#1276)", () => {
  it.each([
    ["fa", { lang: "fa", dir: "rtl" }],
    ["fa-IR", { lang: "fa-IR", dir: "rtl" }],
    ["en", { lang: "en", dir: "ltr" }],
    ["de", { lang: "de", dir: "ltr" }],
    [null, { lang: "en", dir: "ltr" }],
    ['fa" onload="x', { lang: "en", dir: "ltr" }],
    ["", { lang: "en", dir: "ltr" }],
  ])("%j → %j", (locale, expected) => {
    expect(shellLanguage(locale)).toEqual(expected);
  });

  it("puts lang and dir on the document, the body and the content", () => {
    const html = wrapEmailHtml("<p>سلام</p>", { preview: "P", locale: "fa" });
    expect(html).toContain('<html lang="fa" dir="rtl">');
    expect(html).toContain('<body dir="rtl"');
    expect(html).toMatch(/<div dir="rtl" lang="fa" style="[^"]*text-align:right;/);
  });

  it("carries the template's locale through renderForContract", () => {
    const message = renderForContract(
      { subject: "S", body: "<p>سلام</p>", locale: "fa" },
      {},
      { contract: "email", to: "a@example.test" },
    );
    expect(message.shape === "email" && message.html).toContain('<html lang="fa" dir="rtl">');
  });
});

describe("the render path carries the brand to the shell (#1275)", () => {
  it("renderEmailMessage wraps with the brand it is given", () => {
    const msg = renderEmailMessage({ subject: "S", body: "<p>Hi</p>" }, {}, BRAND);
    expect(msg.html).toContain(BRAND.logoUrl!);
  });

  it("renderForContract hands the email contract's brand through, and `bare` skips the shell", () => {
    const wrapped = renderForContract(
      { subject: "S", body: "<p>Hi</p>" },
      {},
      { contract: "email", to: "a@example.test", brand: BRAND },
    );
    expect(wrapped.shape === "email" && wrapped.html).toContain(BRAND.logoUrl!);

    const bare = renderForContract(
      { subject: "S", body: "<p>Hi</p>" },
      {},
      { contract: "email", to: "a@example.test", brand: BRAND, bare: true },
    );
    expect(bare.shape === "email" && bare.html).toBe("<p>Hi</p>");
  });
});
