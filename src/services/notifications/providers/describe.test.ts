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
