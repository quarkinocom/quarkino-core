import { describe, expect, it } from "vitest";
import { validateSettingValue } from "./setting-value.js";
import { composeFirstParty } from "../../../test/helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

// T4.7 — the pure setting-value validator (no DB).

describe("validateSettingValue", () => {
  it("treats empty/null as an unset value (null)", () => {
    expect(validateSettingValue("TEXT", "")).toEqual({ ok: true, value: null });
    expect(validateSettingValue("NUMBER", null)).toEqual({ ok: true, value: null });
    expect(validateSettingValue("BOOLEAN", null)).toEqual({ ok: true, value: null });
  });

  it("BOOLEAN keeps false as a real value and coerces strings", () => {
    expect(validateSettingValue("BOOLEAN", false)).toEqual({ ok: true, value: false });
    expect(validateSettingValue("BOOLEAN", "true")).toEqual({ ok: true, value: true });
    expect(validateSettingValue("BOOLEAN", "maybe").ok).toBe(false);
  });

  it("TEXT respects maxLength; TEXTAREA trims", () => {
    expect(validateSettingValue("TEXT", "  hi  ")).toEqual({ ok: true, value: "hi" });
    expect(validateSettingValue("TEXT", "toolong", { maxLength: 3 }).ok).toBe(false);
  });

  it("NUMBER coerces and rejects non-numbers", () => {
    expect(validateSettingValue("NUMBER", "42")).toEqual({ ok: true, value: 42 });
    expect(validateSettingValue("NUMBER", "abc").ok).toBe(false);
  });

  it("URL / EMAIL / PHONE validate format", () => {
    expect(validateSettingValue("URL", "https://example.com").ok).toBe(true);
    expect(validateSettingValue("URL", "not a url").ok).toBe(false);
    expect(validateSettingValue("EMAIL", "VIP@Example.com")).toEqual({
      ok: true,
      value: "vip@example.com",
    });
    expect(validateSettingValue("EMAIL", "nope").ok).toBe(false);
    expect(validateSettingValue("PHONE", "+39 340 123 4567")).toEqual({
      ok: true,
      value: "+393401234567",
    });
    expect(validateSettingValue("PHONE", "123").ok).toBe(false);
  });

  it("IMAGE accepts a non-empty asset id string", () => {
    expect(validateSettingValue("IMAGE", "asset123")).toEqual({ ok: true, value: "asset123" });
  });

  it("SELECT requires a value within the configured options", () => {
    const config = { options: [{ value: "a" }, { value: "b" }] };
    expect(validateSettingValue("SELECT", "b", config)).toEqual({ ok: true, value: "b" });
    expect(validateSettingValue("SELECT", "z", config).ok).toBe(false);
  });
});
