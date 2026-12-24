import { describe, expect, it } from "vitest";
import { describeConfigField } from "./describe.js";
import { assertChannelProvider } from "./define.js";
import { findProvider } from "./registry.js";
import type { ChannelConfigField } from "./types.js";

const base = { labelKey: "notification.config.smtp_host", required: false } as const;

describe("describeConfigField — #135: a declaration, typed for a form", () => {
  it("names the kind a form draws, and a secret wins over everything", () => {
    const kind = (f: Partial<ChannelConfigField>) =>
      describeConfigField({ name: "x", type: "string", ...base, ...f }).kind;
    expect(kind({})).toBe("text");
    expect(kind({ secret: true })).toBe("secret");
    expect(kind({ type: "number" })).toBe("number");
    expect(kind({ type: "boolean" })).toBe("boolean");
    expect(kind({ options: ["a", "b"] })).toBe("select");
  });

  it("publishes range, options and a pattern's source, and nothing else about a value", () => {
    expect(
      describeConfigField({ name: "n", type: "number", ...base, min: 0, max: 1 }),
    ).toMatchObject({ min: 0, max: 1 });
    expect(
      describeConfigField({ name: "s", type: "string", ...base, options: ["a"], pattern: /^a$/ }),
    ).toMatchObject({ options: ["a"], pattern: "^a$" });
  });

  it("publishes a default, several lines and the currency of an amount, only where declared (#222)", () => {
    expect(
      describeConfigField({ name: "p", type: "number", ...base, default: 0, currencyKey: "c" }),
    ).toMatchObject({ default: 0, currencyKey: "c" });
    expect(
      describeConfigField({ name: "k", type: "string", ...base, secret: true, multiline: true }),
    ).toMatchObject({ kind: "secret", multiline: true });
    expect(Object.keys(describeConfigField({ name: "x", type: "string", ...base }))).not.toEqual(
      expect.arrayContaining(["default"]),
    );
  });

  it("refuses a default a save would refuse, lines on a number, and a currency nobody holds (#222)", () => {
    const smtp = findProvider("EMAIL_SMTP")!;
    const declare = (field: Partial<ChannelConfigField>) => () =>
      assertChannelProvider({
        ...smtp,
        configFields: [
          { name: "a", type: "string", ...base, ...field },
          { name: "code", type: "string", ...base },
        ],
      });
    expect(declare({ default: "x" })).not.toThrow();
    expect(declare({ default: 1 })).toThrow(/default/);
    expect(declare({ default: "x", secret: true })).toThrow(/default/);
    expect(declare({ default: "x", systemOwned: true })).toThrow(/default/);
    expect(declare({ default: "x", options: ["y"] })).toThrow(/default/);
    expect(declare({ type: "number", max: 5, default: 6 })).toThrow(/default/);
    expect(declare({ type: "number", multiline: true })).toThrow(/multiline/);
    expect(declare({ type: "number", currencyKey: "code" })).not.toThrow();
    expect(declare({ type: "number", currencyKey: "nothing" })).toThrow(/currency/);
    expect(declare({ currencyKey: "code" })).toThrow(/currency/);
  });

  it("a provider declaring a range on a string, or an inverted one, or empty options, is refused", () => {
    const smtp = findProvider("EMAIL_SMTP")!;
    const withField = (field: ChannelConfigField) => ({ ...smtp, configFields: [field] });
    expect(() =>
      assertChannelProvider(withField({ name: "a", type: "string", ...base, min: 1 })),
    ).toThrow(/range/);
    expect(() =>
      assertChannelProvider(withField({ name: "a", type: "number", ...base, min: 5, max: 1 })),
    ).toThrow(/range/);
    expect(() =>
      assertChannelProvider(withField({ name: "a", type: "string", ...base, options: [] })),
    ).toThrow(/options/);
  });
});
