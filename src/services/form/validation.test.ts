import { describe, expect, it } from "vitest";
import { validateSubmission } from "./validation.js";
import type { PublicFormFieldDTO } from "../../models/form/form.types.js";
import { composeFirstParty } from "../../../test/helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

function field(
  overrides: Partial<PublicFormFieldDTO> & Pick<PublicFormFieldDTO, "key" | "type">,
): PublicFormFieldDTO {
  return {
    label: overrides.key,
    required: false,
    placeholder: null,
    helpText: null,
    options: null,
    minLength: null,
    maxLength: null,
    sortOrder: 0,
    visibleWhen: null,
    ...overrides,
  };
}

describe("validateSubmission", () => {
  it("flags missing required fields and passes when present", () => {
    const fields = [field({ key: "full_name", type: "TEXT", required: true })];

    const missing = validateSubmission(fields, {});
    expect(missing.errors.full_name).toMatch(/required/i);

    const ok = validateSubmission(fields, { full_name: "Sofia" });
    expect(ok.errors).toEqual({});
    expect(ok.cleaned).toEqual([
      { key: "full_name", label: "full_name", type: "TEXT", value: "Sofia" },
    ]);
  });

  it("treats blank/whitespace as empty for required fields", () => {
    const fields = [field({ key: "name", type: "TEXT", required: true })];
    expect(validateSubmission(fields, { name: "   " }).errors.name).toMatch(/required/i);
  });

  it("stores null for an omitted optional field", () => {
    const fields = [field({ key: "phone", type: "PHONE" })];
    const res = validateSubmission(fields, {});
    expect(res.errors).toEqual({});
    expect(res.cleaned).toEqual([{ key: "phone", label: "phone", type: "PHONE", value: null }]);
  });

  it("validates email format and lowercases it", () => {
    const fields = [field({ key: "email", type: "EMAIL", required: true })];
    expect(validateSubmission(fields, { email: "nope" }).errors.email).toMatch(/valid email/i);
    expect(validateSubmission(fields, { email: "VIP@Example.com" }).cleaned[0]?.value).toBe(
      "vip@example.com",
    );
  });

  it("validates and normalizes a phone number", () => {
    const fields = [field({ key: "phone", type: "PHONE" })];
    expect(validateSubmission(fields, { phone: "123" }).errors.phone).toMatch(/valid phone/i);
    expect(validateSubmission(fields, { phone: "+39 340 123 4567" }).cleaned[0]?.value).toBe(
      "+393401234567",
    );
  });

  it("coerces and validates numbers", () => {
    const fields = [field({ key: "qty", type: "NUMBER" })];
    expect(validateSubmission(fields, { qty: "12" }).cleaned[0]?.value).toBe(12);
    expect(validateSubmission(fields, { qty: "abc" }).errors.qty).toMatch(/valid number/i);
  });

  it("validates dates", () => {
    const fields = [field({ key: "d", type: "DATE" })];
    expect(validateSubmission(fields, { d: "2026-05-01" }).errors).toEqual({});
    expect(validateSubmission(fields, { d: "not-a-date" }).errors.d).toMatch(/valid date/i);
  });

  it("enforces SELECT/RADIO membership", () => {
    const options = [
      { value: "example-works", label: "Example Works" },
      { value: "alpine-goods", label: "Alpine Goods" },
    ];
    const fields = [field({ key: "brand", type: "SELECT", options, required: true })];
    expect(validateSubmission(fields, { brand: "example-works" }).errors).toEqual({});
    expect(validateSubmission(fields, { brand: "brand-x" }).errors.brand).toMatch(/valid option/i);
  });

  it("enforces MULTISELECT membership and requires an array", () => {
    const options = [
      { value: "red", label: "Red" },
      { value: "blue", label: "Blue" },
    ];
    const fields = [field({ key: "colors", type: "MULTISELECT", options })];
    expect(validateSubmission(fields, { colors: ["red", "blue"] }).cleaned[0]?.value).toEqual([
      "red",
      "blue",
    ]);
    expect(validateSubmission(fields, { colors: ["green"] }).errors.colors).toMatch(
      /valid option/i,
    );
    expect(validateSubmission(fields, { colors: "red" }).errors.colors).toBeTruthy();
  });

  it("handles required checkboxes (must be true) and stores booleans", () => {
    const fields = [field({ key: "consent", type: "CHECKBOX", required: true })];
    expect(validateSubmission(fields, { consent: true }).cleaned[0]?.value).toBe(true);
    expect(validateSubmission(fields, { consent: false }).errors.consent).toMatch(/required/i);

    const optional = [field({ key: "gift", type: "CHECKBOX" })];
    expect(validateSubmission(optional, { gift: false }).cleaned[0]?.value).toBe(false);
  });

  it("enforces min/max length on text", () => {
    const fields = [field({ key: "msg", type: "TEXTAREA", minLength: 5, maxLength: 10 })];
    expect(validateSubmission(fields, { msg: "hi" }).errors.msg).toMatch(/at least 5/i);
    expect(validateSubmission(fields, { msg: "way too long here" }).errors.msg).toMatch(
      /at most 10/i,
    );
    expect(validateSubmission(fields, { msg: "just right" }).errors).toEqual({});
  });

  it("FILE stores the uploaded asset id; a required-but-missing file errors", () => {
    const fields = [field({ key: "attachment", type: "FILE", required: true })];
    expect(validateSubmission(fields, {}).errors.attachment).toMatch(/required/i);
    const ok = validateSubmission(fields, { attachment: "asset123" });
    expect(ok.errors).toEqual({});
    expect(ok.cleaned[0]?.value).toBe("asset123");
  });

  it("ignores keys that aren't defined fields (never persisted)", () => {
    const fields = [field({ key: "name", type: "TEXT" })];
    const res = validateSubmission(fields, { name: "Sofia", injected: "evil", isAdmin: true });
    expect(res.cleaned.map((c) => c.key)).toEqual(["name"]);
  });

  it("collects multiple errors at once", () => {
    const fields = [
      field({ key: "name", type: "TEXT", required: true }),
      field({ key: "email", type: "EMAIL", required: true }),
    ];
    const res = validateSubmission(fields, { email: "bad" });
    expect(Object.keys(res.errors).sort()).toEqual(["email", "name"]);
  });
});
