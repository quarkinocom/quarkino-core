import { describe, expect, it } from "vitest";
import {
  normaliseWidgetOrigin,
  normaliseWidgetOrigins,
  originAllowed,
} from "../../src/services/helpdesk/chat/widget-origins.js";

/**
 * The sites that may embed a chat widget (#183 D2): what an operator may write,
 * in the form a browser sends it, and an exact match of a request's `Origin`.
 */

describe("an allowed origin, as written", () => {
  it("is normalised to the form a browser sends: lower case, no default port, no slash", () => {
    expect(normaliseWidgetOrigin("https://Shop.Example")).toBe("https://shop.example");
    expect(normaliseWidgetOrigin("https://shop.example/")).toBe("https://shop.example");
    expect(normaliseWidgetOrigin("https://shop.example:443")).toBe("https://shop.example");
    expect(normaliseWidgetOrigin("https://shop.example:8443")).toBe("https://shop.example:8443");
    expect(normaliseWidgetOrigin("https://a.b.shop.example")).toBe("https://a.b.shop.example");
    // A Unicode name becomes the punycode a browser serialises.
    expect(normaliseWidgetOrigin("https://فروشگاه.example")).toBe(
      "https://xn--mgbtj4c7ad63e.example",
    );
  });

  it("🔒 refuses every scheme but https, localhost and plain http included", () => {
    for (const raw of [
      "http://shop.example",
      "http://localhost:3000",
      "https://localhost",
      "ws://shop.example",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,x",
      "//shop.example",
      "shop.example",
    ]) {
      expect(normaliseWidgetOrigin(raw), raw).toBeNull();
    }
  });

  it("🔒 refuses a wildcard, bare or as a leading label", () => {
    for (const raw of ["*", "https://*", "https://*.shop.example", "https://shop.*.example"]) {
      expect(normaliseWidgetOrigin(raw), raw).toBeNull();
    }
  });

  it("🔒 refuses a path, a query, a fragment, a user and a password", () => {
    for (const raw of [
      "https://shop.example/chat",
      "https://shop.example/?a=1",
      "https://shop.example?a=1",
      "https://shop.example#x",
      "https://user@shop.example",
      "https://user:pass@shop.example",
      "https://shop.example@evil.test",
    ]) {
      expect(normaliseWidgetOrigin(raw), raw).toBeNull();
    }
  });

  it("🔒 refuses an address, a single label, a trailing dot, port 0 and anything the parser would rewrite", () => {
    for (const raw of [
      "https://203.0.113.4",
      "https://[::1]",
      "https://intranet",
      "https://shop.example.",
      "https://shop.example:0",
      " https://shop.example",
      "https://shop.example ",
      "https://shop\t.example",
      // A control character the parser would strip, leaving `https://shop.example`.
      "https://shop\u0000.example",
      "https://shop.exa\u007fmple",
      "https:\\\\shop.example",
      "https://shop.example\\",
      "https://-shop.example",
      "",
      "null",
      `https://${"a".repeat(300)}.example`,
    ]) {
      expect(normaliseWidgetOrigin(raw), JSON.stringify(raw)).toBeNull();
    }
    expect(normaliseWidgetOrigin(42)).toBeNull();
    expect(normaliseWidgetOrigin(null)).toBeNull();
  });

  it("merges two spellings of one site, and names the position of each entry refused", () => {
    expect(normaliseWidgetOrigins(["https://Shop.example", "https://shop.example/"])).toEqual({
      ok: true,
      origins: ["https://shop.example"],
    });
    expect(
      normaliseWidgetOrigins(["https://shop.example", "http://shop.example", "https://*.x.test"]),
    ).toEqual({ ok: false, invalid: [1, 2] });
    expect(normaliseWidgetOrigins([])).toEqual({ ok: true, origins: [] });
  });
});

describe("a request's Origin, matched", () => {
  const allowed = ["https://shop.example", "https://shop.example:8443"];

  it("admits exactly a stored entry", () => {
    expect(originAllowed(allowed, "https://shop.example")).toBe(true);
    expect(originAllowed(allowed, "https://shop.example:8443")).toBe(true);
  });

  it("🔒 refuses a lookalike: a suffix, a prefix, another scheme, another port, a case", () => {
    for (const origin of [
      "https://shop.example.evil.test",
      "https://evilshop.example",
      "https://evil.shop.example",
      "http://shop.example",
      "https://shop.example:443",
      "https://shop.example:8080",
      "https://SHOP.example",
      "https://shop.example/",
      "https://shop.exampl",
      "null",
      "",
    ]) {
      expect(originAllowed(allowed, origin), origin).toBe(false);
    }
    expect(originAllowed(allowed, undefined)).toBe(false);
    expect(originAllowed(allowed, ["https://shop.example"])).toBe(false);
  });

  it("🔒 admits nobody from an empty list", () => {
    expect(originAllowed([], "https://shop.example")).toBe(false);
  });
});
