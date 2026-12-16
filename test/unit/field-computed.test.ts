import { describe, expect, it } from "vitest";
import {
  COMPUTE_OPS,
  MAX_COMPUTE_DEPTH,
  MAX_COMPUTE_NODES,
  assertComputationsValid,
  computationInputs,
  computationOrder,
  evaluateComputation,
  parseComputation,
  type FieldComputation,
} from "../../src/services/fields/compute.js";
import { fieldAccessFor, unreadableKeys } from "../../src/services/fields/permission.js";

/**
 * A field whose value is DERIVED, not entered (M58 T58.5, #191).
 *
 * ## Why there is no expression language here, and no test for one
 *
 * D58.1: a closed declarative calculator. `eval`, `new Function`, a template
 * engine with expression support and any library that walks the prototype chain
 * are disqualified regardless of convenience — a computed field is
 * author-supplied logic running on our server, and that is a security question
 * before it is an ergonomics one. JSONLogic and CEL are both good and both ship
 * an EXPRESSION LANGUAGE to an author who asked for a full name and a total.
 *
 * So the hostile cases below are not "can it be escaped" — there is no string
 * that is ever parsed as code, so there is nothing to escape from. They are the
 * two failures a data-shaped calculator actually has: a definition that never
 * terminates, and one that is enormous. Both are refused when the definition is
 * written, and the evaluator carries a runtime belt for a row written straight
 * to the database.
 */
const compute = (op: string, args: unknown[]): FieldComputation =>
  ({ op, args }) as FieldComputation;

describe("the calculator is closed, total and bounded (T58.5 AC 1, AC 6)", () => {
  it("🔒 exactly three operations, and an unknown one does not parse", () => {
    // The closed set is the security property. A definition naming an operation
    // nobody implemented must not survive into storage looking like one that
    // works.
    expect([...COMPUTE_OPS]).toEqual(["concat", "sum", "coalesce"]);
    expect(parseComputation({ op: "exec", args: [] })).toBeNull();
    expect(parseComputation({ op: "sum" })).toBeNull();
    expect(parseComputation("sum(1,2)")).toBeNull();
    expect(parseComputation(null)).toBeNull();
  });

  it("🔒 an argument nothing recognises is DROPPED, never carried through", () => {
    // A stored definition is JSON and may have been written by hand. An opaque
    // object reaching the evaluator is how a calculator acquires a shape its
    // author never declared.
    const parsed = parseComputation({
      op: "concat",
      args: [{ field: "a" }, { __proto__: { polluted: true } }, [1, 2], "x"],
    });
    expect(parsed?.args).toEqual([{ field: "a" }, "x"]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("AC 6 — a missing or null input has a DEFINED answer, per operation", () => {
    const values = { first: "Ada", middle: null, last: "Lovelace", hours: 3, note: "x" };

    // `concat` skips a blank rather than writing "null" into a person's name.
    expect(
      evaluateComputation(
        compute("concat", [{ field: "first" }, " ", { field: "middle" }, { field: "last" }]),
        values,
      ),
    ).toBe("Ada Lovelace");

    // `sum` skips a non-number rather than poisoning a total with NaN.
    expect(
      evaluateComputation(compute("sum", [{ field: "hours" }, { field: "note" }, 4]), values),
    ).toBe(7);
    expect(evaluateComputation(compute("sum", [{ field: "nothing" }]), values)).toBe(0);

    // `coalesce` answers null when nothing has an answer, never undefined.
    expect(
      evaluateComputation(compute("coalesce", [{ field: "middle" }, { field: "gone" }]), values),
    ).toBeNull();
    expect(
      evaluateComputation(compute("coalesce", [{ field: "middle" }, { field: "last" }]), values),
    ).toBe("Lovelace");
  });

  it("🔒 AC 1 — a hostile definition cannot loop, and is refused before it is stored", () => {
    // Self-reference and a cycle, both at DEFINITION write. A cycle discovered
    // while validating a record is a request that hangs.
    expect(() =>
      assertComputationsValid([
        { key: "a", type: "text", computed: compute("concat", [{ field: "a" }]) },
      ]),
    ).toThrowError(expect.objectContaining({ statusCode: 422 }));

    let thrown: unknown;
    try {
      assertComputationsValid([
        { key: "a", type: "text", computed: compute("concat", [{ field: "b" }]) },
        { key: "b", type: "text", computed: compute("concat", [{ field: "c" }]) },
        { key: "c", type: "text", computed: compute("concat", [{ field: "a" }]) },
      ]);
    } catch (error) {
      thrown = error;
    }
    const details = JSON.stringify(thrown);
    expect(details).toContain("field.computed_cycle");
    for (const key of ["a", "b", "c"]) expect(details).toContain(key);
  });

  it("🔒 AC 1 — depth and size are bounded, and the evaluator stops on its own", () => {
    let deep: FieldComputation = compute("concat", ["x"]);
    for (let i = 0; i < MAX_COMPUTE_DEPTH + 2; i += 1) deep = compute("concat", [deep]);
    expect(() =>
      assertComputationsValid([{ key: "a", type: "text", computed: deep }]),
    ).toThrowError(expect.objectContaining({ statusCode: 422 }));

    const wide = compute(
      "concat",
      Array.from({ length: MAX_COMPUTE_NODES + 5 }, () => "x"),
    );
    expect(() =>
      assertComputationsValid([{ key: "a", type: "text", computed: wide }]),
    ).toThrowError(expect.objectContaining({ statusCode: 422 }));

    // The runtime belt: a row written straight to the database gets a bounded
    // answer rather than a stack overflow, and it RETURNS rather than throws —
    // a record that is already stored must still be readable.
    expect(() => evaluateComputation(deep, {})).not.toThrow();
  });

  it("🔴 AC 7 — a type error is caught at DEFINITION write, not at record write", () => {
    // Summing a text field. Caught now, when an operator is present, rather
    // than by whoever saves the next record — who did not cause it and cannot
    // fix it.
    let thrown: unknown;
    try {
      assertComputationsValid([
        { key: "note", type: "text" },
        { key: "total", type: "number", computed: compute("sum", [{ field: "note" }]) },
      ]);
    } catch (error) {
      thrown = error;
    }
    expect(JSON.stringify(thrown)).toContain("field.computed_input_not_numeric");
    expect(JSON.stringify(thrown), "the refusal names the input").toContain("note");

    // …and a numeric input is accepted, so the rule is not "sum never works".
    expect(() =>
      assertComputationsValid([
        { key: "hours", type: "number" },
        { key: "total", type: "number", computed: compute("sum", [{ field: "hours" }]) },
      ]),
    ).not.toThrow();
  });

  it("an input that does not exist is refused, naming it", () => {
    let thrown: unknown;
    try {
      assertComputationsValid([
        { key: "total", type: "number", computed: compute("sum", [{ field: "nowhere" }]) },
      ]);
    } catch (error) {
      thrown = error;
    }
    expect(JSON.stringify(thrown)).toContain("field.computed_unknown_input");
    expect(JSON.stringify(thrown)).toContain("nowhere");
  });

  it("computed fields evaluate in DEPENDENCY order, not declaration order", () => {
    // A computation may read another computed field, so a single pass in
    // declaration order would read a value that has not been produced yet.
    const fields = [
      { key: "full", type: "text", computed: compute("concat", [{ field: "greeting" }, "!"]) },
      { key: "greeting", type: "text", computed: compute("concat", ["Hello ", { field: "name" }]) },
      { key: "name", type: "text" },
    ];
    expect(computationOrder(fields)).toEqual(["greeting", "full"]);
    expect(computationInputs(fields[0]!.computed!)).toEqual(["greeting"]);
  });
});

describe("🔒 AC 5 — a computed field is not an oracle for what you may not read", () => {
  it("🔴 inherits its inputs' restriction, transitively", () => {
    // The most subtle leak in the milestone, and it is the COMPOSITION of two
    // features that are each correct alone. An actor who may not read `salary`
    // reads `salary_band`, which is computed from it, and now knows the salary
    // to within a band. The same shape covers "is the margin positive" and
    // every other derivation.
    const fields = [
      { key: "name", type: "text" },
      { key: "salary", type: "number", readPermission: "orders.view" },
      { key: "band", type: "text", computed: compute("sum", [{ field: "salary" }]) },
      // …and one level further out, because a closure that stopped at one hop
      // would be defeated by an intermediate nobody restricted.
      { key: "summary", type: "text", computed: compute("concat", [{ field: "band" }]) },
    ];

    const stranger = fieldAccessFor(["content_types.view"]);
    expect([...unreadableKeys(fields, stranger)].sort()).toEqual(["band", "salary", "summary"]);

    // An actor who holds it sees all three, so the rule is the permission and
    // not a blanket refusal of computed fields.
    const allowed = fieldAccessFor(["orders.view"]);
    expect([...unreadableKeys(fields, allowed)]).toEqual([]);
  });

  it("an unrestricted computed field over unrestricted inputs stays readable", () => {
    // Non-vacuity for the closure: a rule that withheld every computed field
    // would pass the assertion above and be useless.
    const fields = [
      { key: "first", type: "text" },
      { key: "last", type: "text" },
      { key: "full", type: "text", computed: compute("concat", [{ field: "first" }]) },
    ];
    expect([...unreadableKeys(fields, fieldAccessFor([]))]).toEqual([]);
  });
});
