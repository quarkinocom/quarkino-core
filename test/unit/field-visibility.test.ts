import { describe, expect, it } from "vitest";
import { resolveHiddenFields, validateFieldValue } from "../../src/services/fields/validate.js";
import {
  assertConditionsResolvable,
  conditionMet,
  parseFieldCondition,
} from "../../src/services/fields/visibility.js";
import type { FieldSpec } from "../../src/services/fields/types.js";

/**
 * A field is shown only while its controlling field agrees (M58 T58.2, #188).
 *
 * ## The one decision this file is mostly about
 *
 * A hidden field has NO VALUE. Everything below follows from that single
 * sentence, and the ACs it answers are the ones the breakdown asked to be
 * chosen between rather than assumed:
 *
 *   - its `required` does not apply (AC 2) — the bug every implementation of
 *     this feature ships at least once, because obligation is the older idea
 *     and gets evaluated first;
 *   - a submitted value is REFUSED (AC 3), not ignored and not stored, so the
 *     value cannot reappear the day the controlling field changes back;
 *   - and its stored value does not survive the write (AC 4). That is the
 *     `retained` half of the breakdown's recommendation, deliberately not
 *     taken: the write carries no value for a hidden field, so a record that
 *     says the question was not asked does not also carry an answer to it. The
 *     panel holds unsaved state, so an author toggling a checkbox twice in one
 *     session loses nothing.
 *
 * ## Why the controlling value goes through the engine first
 *
 * A ticked HTML checkbox posts `"on"`. A condition written `equals: true` — the
 * only way anybody writes one — would never fire against the raw string, and
 * would fail SILENTLY, which for a visibility rule means a required field that
 * nobody can see. `resolveHiddenFields` coerces each controlling value through
 * its own field's type before comparing, and the checkbox case below is that
 * assertion.
 */
const bool = (key: string, over: Partial<FieldSpec> = {}): FieldSpec => ({
  key,
  label: key,
  type: "boolean",
  strictness: "coercing",
  onEmpty: "false",
  ...over,
});

const text = (key: string, over: Partial<FieldSpec> = {}): FieldSpec => ({
  key,
  label: key,
  type: "text",
  strictness: "coercing",
  onEmpty: "null",
  ...over,
});

describe("a field shown only when a sibling agrees (T58.2)", () => {
  it("AC 1 — with the condition met, the field is validated exactly as before", () => {
    const specs = [
      bool("has_company"),
      text("vat", { required: true, visibleWhen: { field: "has_company", equals: true } }),
    ];
    const values = { has_company: true, vat: "IT123" };
    const hidden = resolveHiddenFields(specs, values);

    expect([...hidden]).toEqual([]);
    const outcome = validateFieldValue(specs[1]!, values.vat, { hidden });
    expect(outcome).toEqual({ ok: true, value: "IT123" });

    // …and the obligation is still an obligation while the field is shown.
    const missing = validateFieldValue(specs[1]!, undefined, {
      hidden: resolveHiddenFields(specs, { has_company: true }),
    });
    expect(missing).toEqual({ ok: false, messageKey: "field.required" });
  });

  it("🔴 AC 2 — a hidden field's `required` does not apply", () => {
    // Write it first, says the task's test notes, because it fails on every
    // naive implementation that evaluates `required` before visibility.
    const specs = [
      bool("has_company"),
      text("vat", { required: true, visibleWhen: { field: "has_company", equals: true } }),
    ];
    const hidden = resolveHiddenFields(specs, { has_company: false });

    expect([...hidden]).toEqual(["vat"]);
    expect(validateFieldValue(specs[1]!, undefined, { hidden })).toEqual({ ok: true, omit: true });
  });

  it("🔴 AC 3 — a value submitted for a hidden field is REFUSED, never stored", () => {
    const specs = [
      bool("has_company"),
      text("vat", { visibleWhen: { field: "has_company", equals: true } }),
    ];
    const hidden = resolveHiddenFields(specs, { has_company: false, vat: "IT123" });
    const outcome = validateFieldValue(specs[1]!, "IT123", { hidden });

    expect(outcome.ok).toBe(false);
    expect(outcome).toMatchObject({
      messageKey: "field.hidden_not_writable",
      // The refusal names the CONTROLLING field, not the refused one: the
      // author is looking at the field they typed into and needs to be told
      // which other answer put it out of reach.
      params: { field: "has_company" },
    });
  });

  it("AC 4 — the hidden field contributes nothing to the record", () => {
    // The stored-value question, asserted at the level it is decided: the
    // outcome carries `omit`, so the surface writes no key, so a record saved
    // while the field is hidden holds no answer for it.
    const specs = [
      bool("has_company"),
      text("vat", { visibleWhen: { field: "has_company", equals: true } }),
    ];
    const hidden = resolveHiddenFields(specs, { has_company: false });

    expect(validateFieldValue(specs[1]!, null, { hidden })).toEqual({ ok: true, omit: true });
  });

  it("🔴 the controlling value is COERCED before it is compared", () => {
    // A ticked checkbox posts "on"; a number field posts "3". Compared raw,
    // neither condition below would ever fire, and nothing would say so.
    const checkbox = [
      bool("subscribe"),
      text("frequency", { visibleWhen: { field: "subscribe", equals: true } }),
    ];
    expect([...resolveHiddenFields(checkbox, { subscribe: "on" })]).toEqual([]);
    expect([...resolveHiddenFields(checkbox, { subscribe: "off" })]).toEqual(["frequency"]);

    const numeric = [
      { ...text("seats"), type: "number" },
      text("names", { visibleWhen: { field: "seats", equals: 3 } }),
    ];
    expect([...resolveHiddenFields(numeric, { seats: "3" })]).toEqual([]);
  });

  it("a chain resolves in one pass, and a multiselect compares by content", () => {
    const specs = [
      bool("a"),
      bool("b", { visibleWhen: { field: "a", equals: true } }),
      text("c", { visibleWhen: { field: "b", equals: true } }),
    ];
    // `b` is hidden, and `c` reads b's ANSWER rather than b's hidden-ness —
    // which is the reading that makes this terminate without a graph walk.
    expect([...resolveHiddenFields(specs, { a: false, b: true })]).toEqual(["b"]);
    expect([...resolveHiddenFields(specs, { a: false, b: false })].sort()).toEqual(["b", "c"]);

    expect(
      conditionMet({ field: "tags", equals: ["x", "y"] }, { tags: ["x", "y"] }),
      "a list compares by content — `===` would never match one",
    ).toBe(true);
    expect(conditionMet({ field: "tags", equals: ["x"] }, { tags: ["x", "y"] })).toBe(false);
    // An absent key and an explicitly cleared one are the same state.
    expect(conditionMet({ field: "x", equals: null }, {})).toBe(true);
  });

  it("a condition naming a field the record does not have hides the field", () => {
    // Fail-closed rather than fail-open. The write-time guard makes this
    // unreachable through the API; a row edited by hand, or a field detached
    // by a migration, is what it is for. Showing the field would mean
    // collecting an answer to a question whose premise nobody can check.
    const specs = [text("b", { visibleWhen: { field: "gone", equals: true } })];
    expect([...resolveHiddenFields(specs, { b: "x" })]).toEqual(["b"]);
  });

  it("🔴 AC 8 — a type's `validate` never sees a sibling, or the hidden set", () => {
    // Exit criterion 3 in one assertion. `hidden` is a fact about the record,
    // so it belongs to the engine; a type that could read it is a type that can
    // branch on its siblings, and every field validator here became testable by
    // not being able to.
    //
    // Asserted on the object a type actually receives, which is reachable
    // through `validateChild`: a repeatable type is handed the very context the
    // engine built, and passes it down. If `hidden` were on `FieldContext`
    // instead of on the engine's own options, it would be in here.
    const seen: Record<string, unknown>[] = [];
    const group: FieldSpec = {
      key: "rows",
      label: "rows",
      type: "group",
      config: { subFields: [text("p")] },
    };

    const outcome = validateFieldValue(group, [{ p: "v" }], {
      hidden: new Set<string>(["something_else"]),
      validateChild: (spec, raw, context) => {
        seen.push(context as unknown as Record<string, unknown>);
        return { ok: true, value: raw };
      },
    });

    expect(outcome.ok, "the fixture must actually validate, or nothing was observed").toBe(true);
    expect(
      seen.length,
      "no child context was captured — this assertion would be vacuous",
    ).toBeGreaterThan(0);
    for (const context of seen) {
      expect(Object.keys(context)).not.toContain("hidden");
      expect(Object.keys(context)).not.toContain("siblings");
      // …and what it DOES receive is unchanged: resolution, depth, strictness.
      expect(Object.keys(context)).toContain("resolution");
    }
  });
});

describe("a condition is refused when the DEFINITION is written (T58.2 AC 5)", () => {
  it("🔴 refuses a field that depends on itself", () => {
    expect(() =>
      assertConditionsResolvable([{ key: "a", visibleWhen: { field: "a", equals: true } }]),
    ).toThrowError(expect.objectContaining({ statusCode: 422 }));
  });

  it("🔴 refuses a condition naming a field the record does not have", () => {
    let thrown: unknown;
    try {
      assertConditionsResolvable([
        { key: "a" },
        { key: "b", visibleWhen: { field: "nowhere", equals: true } },
      ]);
    } catch (error) {
      thrown = error;
    }
    expect(JSON.stringify(thrown)).toContain("field.condition_unknown_field");
    expect(JSON.stringify(thrown), "the refusal names the missing field").toContain("nowhere");
  });

  it("🔴 refuses a cycle, and NAMES it", () => {
    // A cycle found at validation time is a request that hangs. Found here it
    // is a 422 an operator can act on — and the message carries the whole ring,
    // because "b depends on a" is not actionable when the problem is that a
    // depends on c and c depends on b.
    let thrown: unknown;
    try {
      assertConditionsResolvable([
        { key: "a", visibleWhen: { field: "c", equals: true } },
        { key: "b", visibleWhen: { field: "a", equals: true } },
        { key: "c", visibleWhen: { field: "b", equals: true } },
      ]);
    } catch (error) {
      thrown = error;
    }
    const details = JSON.stringify(thrown);
    expect(details).toContain("field.condition_cycle");
    for (const key of ["a", "b", "c"]) expect(details).toContain(key);
  });

  it("accepts a long acyclic chain, and a diamond", () => {
    expect(() =>
      assertConditionsResolvable([
        { key: "a" },
        { key: "b", visibleWhen: { field: "a", equals: true } },
        { key: "c", visibleWhen: { field: "b", equals: true } },
        { key: "d", visibleWhen: { field: "b", equals: true } },
        { key: "e", visibleWhen: { field: "d", equals: "x" } },
      ]),
    ).not.toThrow();
  });

  it("a stored condition is parsed, never trusted", () => {
    // The column is JSON. A row written before the shape settled, or by hand,
    // must read as "always shown" rather than as a condition nothing satisfies.
    expect(parseFieldCondition({ field: "a", equals: true })).toEqual({ field: "a", equals: true });
    expect(parseFieldCondition({ field: "a", equals: ["x"] })).toEqual({
      field: "a",
      equals: ["x"],
    });
    for (const junk of [
      null,
      undefined,
      "a=b",
      [],
      {},
      { field: "" },
      { field: "a" },
      { field: 1, equals: true },
      { field: "a", equals: { nested: true } },
      { field: "a", equals: [1, 2] },
    ]) {
      expect(parseFieldCondition(junk), `${JSON.stringify(junk)} is not a condition`).toBeNull();
    }
  });
});
