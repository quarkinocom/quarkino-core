import { describe, expect, it } from "vitest";
import { typstString } from "./typst-template.js";

/**
 * The escaping boundary (T62.5). Every dynamic value crosses into Typst
 * source through `typstString`, so this is the one function standing between
 * a buyer's name and code execution in the renderer.
 */
describe("typstString", () => {
  it("escapes quotes and backslashes — the two characters that end a string", () => {
    expect(typstString('He said "hi"')).toBe('"He said \\"hi\\""');
    expect(typstString("C:\\path\\file")).toBe('"C:\\\\path\\\\file"');
  });

  it("keeps Typst markup inert: a hash or star is data inside a string literal", () => {
    expect(typstString('#import "/etc/passwd"')).toBe('"#import \\"/etc/passwd\\""');
    expect(typstString("*bold* _em_ [content]")).toBe('"*bold* _em_ [content]"');
  });

  it("passes Persian text through untouched", () => {
    expect(typstString("فروشگاه نمونهٔ ایرانیان")).toBe('"فروشگاه نمونهٔ ایرانیان"');
  });

  it("encodes newlines and strips nothing silently — controls become escapes", () => {
    expect(typstString("a\nb")).toBe('"a\\nb"');
    expect(typstString("a\u0007b")).toBe('"a\\u{7}b"');
  });
});
