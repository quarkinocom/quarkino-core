import { describe, expect, it } from "vitest";
import { validateSpecValues } from "../../src/services/spec/spec-validation.js";
import type { ResolvedSpecKey } from "../../src/models/spec/spec.types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

// T15.3 — pure spec value validation engine (no DB).

function key(
  partial: Partial<ResolvedSpecKey> & { id: string; type: ResolvedSpecKey["type"] },
): ResolvedSpecKey {
  return {
    key: partial.key ?? partial.id,
    label: partial.label ?? partial.id,
    unit: partial.unit ?? null,
    options: partial.options ?? [],
    config: partial.config ?? {},
    ...partial,
  };
}

describe("validateSpecValues (T15.3)", () => {
  it("validates and normalizes each type on the happy path", () => {
    const keys: ResolvedSpecKey[] = [
      key({ id: "t", type: "TEXT" }),
      key({ id: "ta", type: "TEXTAREA" }),
      key({ id: "b", type: "BOOLEAN" }),
      key({ id: "n", type: "NUMBER", config: { min: 0, max: 100 } }),
      key({ id: "s", type: "SELECT", options: ["a", "b"] }),
      key({ id: "m", type: "MULTISELECT", options: ["x", "y", "z"] }),
    ];
    const { values, errors } = validateSpecValues(keys, {
      t: "  hi  ",
      ta: "line1\nline2",
      b: false,
      n: 42,
      s: "a",
      m: ["x", "y"],
    });
    expect(errors).toEqual({});
    expect(values).toEqual({
      t: "hi", // trimmed
      ta: "line1\nline2", // newlines preserved
      b: false, // false is a real value, not "empty"
      n: 42,
      s: "a",
      m: ["x", "y"],
    });
  });

  it("refuses a repeated option instead of quietly collapsing it (M35 D8)", () => {
    // This file used to assert `["x","y","x"] → ["x","y"]`. The spec validator
    // was alone in deduplicating; content and forms stored the repeat. JSON
    // Schema's `uniqueItems` is a constraint, not a rewrite, so all three now
    // refuse — the sender is told rather than silently reinterpreted.
    const keys = [key({ id: "m", type: "MULTISELECT", options: ["x", "y", "z"] })];
    const { values, errors } = validateSpecValues(keys, { m: ["x", "y", "x"] });
    expect(errors.m).toMatch(/twice/i);
    expect(values).not.toHaveProperty("m");
  });

  it("produces a field-scoped error for each type's failure, accepting nothing", () => {
    const keys: ResolvedSpecKey[] = [
      key({ id: "n", type: "NUMBER", config: { min: 1, max: 5 } }),
      key({ id: "s", type: "SELECT", options: ["a"] }),
      key({ id: "m", type: "MULTISELECT", options: ["x"] }),
      key({ id: "b", type: "BOOLEAN" }),
      key({ id: "t", type: "TEXT", config: { maxLength: 3 } }),
    ];
    const { values, errors } = validateSpecValues(keys, {
      n: 9, // > max
      s: "nope", // not an option
      m: ["x", "q"], // q not an option
      b: "true", // not a strict boolean
      t: "toolong", // > maxLength
    });
    expect(Object.keys(errors).sort()).toEqual(["b", "m", "n", "s", "t"]);
    expect(values).toEqual({});
  });

  it("rejects numeric-looking strings and non-finite numbers (strict)", () => {
    const keys = [key({ id: "n", type: "NUMBER" })];
    expect(validateSpecValues(keys, { n: "42" }).errors.n).toBeTruthy();
    expect(validateSpecValues(keys, { n: Number.POSITIVE_INFINITY }).errors.n).toBeTruthy();
    expect(validateSpecValues(keys, { n: Number.NaN }).errors.n).toBeTruthy();
    expect(validateSpecValues(keys, { n: 0 }).values.n).toBe(0); // 0 is valid, not "empty"
  });

  it("errors on a required missing key and omits a non-required missing key", () => {
    const keys: ResolvedSpecKey[] = [
      key({ id: "req", type: "TEXT", config: { required: true } }),
      key({ id: "opt", type: "TEXT" }),
      key({ id: "reqm", type: "MULTISELECT", options: ["x"], config: { required: true } }),
    ];
    const { values, errors } = validateSpecValues(keys, { opt: undefined, reqm: [] });
    expect(errors.req).toBeTruthy(); // missing required
    expect(errors.reqm).toBeTruthy(); // empty array counts as missing for required
    expect(values).not.toHaveProperty("opt"); // omitted, not null-filled
    expect(values).not.toHaveProperty("req");
  });

  it("ignores input keys that aren't in the form (membership is the caller's job)", () => {
    const keys = [key({ id: "known", type: "TEXT" })];
    const { values, errors } = validateSpecValues(keys, { known: "ok", stranger: "ignored" });
    expect(values).toEqual({ known: "ok" });
    expect(errors).toEqual({});
  });
});
