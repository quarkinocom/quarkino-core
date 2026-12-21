import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ERROR_KEYS_KEY,
  INFO_SAMPLE,
  WEBHOOKS_KEY,
  changesOf,
  compareSpecs,
  formatChanges,
  formatInherited,
  splitInherited,
  verdict,
  type SpecChange,
} from "../../scripts/spec-diff/lib.js";
import { releaseSpec, sourceFromEnv, SPEC_ASSET } from "../../scripts/spec-diff/release.js";

/**
 * The breaking-change taxonomy, one case per rule (#21 AC9, M49 T49.7).
 *
 * These are the real coverage. The CI wiring is exercised once, by hand, on a
 * real branch (AC7); everything about *what counts as breaking* is decided
 * here, against hand-built spec pairs, because a taxonomy tested through a
 * pipeline is a taxonomy tested once a fortnight.
 *
 * The rule identifiers are oasdiff's, verbatim, so a verdict can be looked up
 * in their documentation — see https://www.oasdiff.com/docs/breaking-changes.
 */

/** A minimal spec: one operation, whose pieces each case overrides. */
function spec(operation: Record<string, unknown>): unknown {
  return { openapi: "3.0.3", paths: { "/things": { get: operation } } };
}

const jsonSchema = (schema: unknown) => ({ content: { "application/json": { schema } } });

const responseWith = (schema: unknown) => ({ responses: { "200": jsonSchema(schema) } });

const bodyWith = (schema: unknown) => ({
  responses: { "200": jsonSchema({ type: "object" }) },
  requestBody: jsonSchema(schema),
});

/** The rules that fired, as `rule` strings, so a case reads as its taxonomy row. */
const rules = (before: unknown, after: unknown, severity: SpecChange["severity"]): string[] =>
  changesOf(compareSpecs(before, after), severity)
    .map((change) => change.rule)
    .sort();

describe("breaking rules (#21 AC2)", () => {
  it("a removed path", () => {
    const before = { paths: { "/things": { get: {} }, "/gone": { get: {} } } };
    const after = { paths: { "/things": { get: {} } } };
    expect(rules(before, after, "breaking")).toEqual(["api-path-removed"]);
  });

  it("a removed operation", () => {
    const before = { paths: { "/things": { get: {}, post: {} } } };
    const after = { paths: { "/things": { get: {} } } };
    expect(rules(before, after, "breaking")).toEqual(["api-operation-removed"]);
  });

  it("a removed response status", () => {
    const before = spec({ responses: { "200": {}, "404": {} } });
    const after = spec({ responses: { "200": {} } });
    expect(rules(before, after, "breaking")).toEqual(["response-removed"]);
  });

  it("a removed response field", () => {
    const before = spec(
      responseWith({ type: "object", properties: { id: { type: "string" }, name: {} } }),
    );
    const after = spec(responseWith({ type: "object", properties: { id: { type: "string" } } }));
    expect(rules(before, after, "breaking")).toEqual(["response-property-removed"]);
  });

  it("a renamed response field, which arrives as a removal", () => {
    // Deliberately not guessed at. Pairing an unrelated removal with an
    // unrelated addition and calling it a rename is a heuristic that is wrong
    // exactly when it matters; the removal is breaking either way, so the
    // VERDICT is right and only the wording is less specific.
    const before = spec(responseWith({ type: "object", properties: { name: {} } }));
    const after = spec(responseWith({ type: "object", properties: { fullName: {} } }));
    const changes = compareSpecs(before, after);
    expect(rules(before, after, "breaking")).toEqual(["response-property-removed"]);
    expect(changesOf(changes, "info").map((c) => c.rule)).toEqual(["response-property-added"]);
  });

  it("a nested response field, so the walk is not one level deep", () => {
    const before = spec(
      responseWith({
        type: "object",
        properties: {
          rows: { type: "array", items: { type: "object", properties: { id: {}, note: {} } } },
        },
      }),
    );
    const after = spec(
      responseWith({
        type: "object",
        properties: {
          rows: { type: "array", items: { type: "object", properties: { id: {} } } },
        },
      }),
    );
    const [change] = changesOf(compareSpecs(before, after), "breaking");
    expect(change?.rule).toBe("response-property-removed");
    expect(change?.detail).toContain("rows[].note");
  });

  it("a NEW required request property", () => {
    const before = spec(bodyWith({ type: "object", properties: { a: {} }, required: ["a"] }));
    const after = spec(
      bodyWith({ type: "object", properties: { a: {}, b: {} }, required: ["a", "b"] }),
    );
    expect(rules(before, after, "breaking")).toEqual(["request-property-added-required"]);
  });

  it("a widened request requirement — an existing optional property becomes required", () => {
    const before = spec(
      bodyWith({ type: "object", properties: { a: {}, b: {} }, required: ["a"] }),
    );
    const after = spec(
      bodyWith({ type: "object", properties: { a: {}, b: {} }, required: ["a", "b"] }),
    );
    expect(rules(before, after, "breaking")).toEqual(["request-property-became-required"]);
  });

  /**
   * The other side of #744's escape, and the reason it is narrower than "under
   * an optional parent". `window` is optional and stays optional — but it
   * ALREADY EXISTED, so callers are sending it, and a new required `band`
   * inside it turns every one of those calls into a 400.
   */
  it("an OLD optional object gaining a required property is still a break", () => {
    const withWindow = (properties: Record<string, unknown>, required: string[]) =>
      spec(
        bodyWith({
          type: "object",
          properties: { window: { type: "object", properties, required } },
        }),
      );
    const before = withWindow({ from: {} }, []);
    const after = withWindow({ from: {}, band: {} }, ["band"]);
    expect(rules(before, after, "breaking")).toEqual(["request-property-added-required"]);
  });

  it("a NEW REQUIRED object is a break, and so are the requirements inside it", () => {
    const before = spec(bodyWith({ type: "object", properties: { name: {} }, required: ["name"] }));
    const after = spec(
      bodyWith({
        type: "object",
        properties: {
          name: {},
          rule: { type: "object", properties: { band: {} }, required: ["band"] },
        },
        required: ["name", "rule"],
      }),
    );
    expect(rules(before, after, "breaking")).toEqual([
      "request-property-added-required",
      "request-property-added-required",
    ]);
  });

  /**
   * The array segment, which is where the ancestor walk earns its one line of
   * string handling. `rows[].band` hangs from `rows[]`, and `rows[]` is not a
   * field — `rows` is. Comparing the unstripped segment against the previous
   * spec finds nothing, calls the parent new-and-optional, and excuses a
   * requirement that breaks every caller of a new required array.
   */
  it("a NEW REQUIRED array whose items require a property", () => {
    const before = spec(bodyWith({ type: "object", properties: { name: {} }, required: ["name"] }));
    const after = spec(
      bodyWith({
        type: "object",
        properties: {
          name: {},
          rows: {
            type: "array",
            items: { type: "object", properties: { band: {} }, required: ["band"] },
          },
        },
        required: ["name", "rows"],
      }),
    );
    expect(rules(before, after, "breaking")).toEqual([
      "request-property-added-required",
      "request-property-added-required",
    ]);
  });

  it("a parameter that becomes required, and a new required parameter", () => {
    const before = spec({
      responses: {},
      parameters: [{ name: "q", in: "query", required: false }],
    });
    const after = spec({
      responses: {},
      parameters: [
        { name: "q", in: "query", required: true },
        { name: "tenant", in: "query", required: true },
      ],
    });
    expect(rules(before, after, "breaking")).toEqual([
      "request-parameter-added-required",
      "request-parameter-became-required",
    ]);
  });
});

describe("additive is not breaking (#21 AC1)", () => {
  it("an added optional response field", () => {
    const before = spec(responseWith({ type: "object", properties: { id: {} } }));
    const after = spec(responseWith({ type: "object", properties: { id: {}, extra: {} } }));
    expect(rules(before, after, "breaking")).toEqual([]);
    expect(rules(before, after, "info")).toEqual(["response-property-added"]);
  });

  it("an added optional request property", () => {
    const before = spec(bodyWith({ type: "object", properties: { a: {} }, required: ["a"] }));
    const after = spec(bodyWith({ type: "object", properties: { a: {}, b: {} }, required: ["a"] }));
    expect(rules(before, after, "breaking")).toEqual([]);
  });

  it("a new path, a new operation and a new response status", () => {
    const before = { paths: { "/things": { get: { responses: { "200": {} } } } } };
    const after = {
      paths: {
        "/things": { get: { responses: { "200": {}, "202": {} } }, post: {} },
        "/new": { get: {} },
      },
    };
    expect(rules(before, after, "breaking")).toEqual([]);
    expect(rules(before, after, "info")).toEqual([
      "api-operation-added",
      "api-path-added",
      "response-status-added",
    ]);
  });

  /**
   * #744 — the eight false breaking lines M59 took a `breaking-change` label
   * for. The four leaves of `anomalyRule` are required WITHIN it, and
   * `anomalyRule` itself is new and optional, so no caller of the previous
   * spec can be affected: omit it and nothing changes; send it and you are
   * using a shape that did not exist.
   */
  it("a NEW optional object whose own properties are required", () => {
    const before = spec(bodyWith({ type: "object", properties: { name: {} }, required: ["name"] }));
    const after = spec(
      bodyWith({
        type: "object",
        properties: {
          name: {},
          anomalyRule: {
            type: "object",
            properties: { metric: {}, comparison: {}, band: {}, reAlert: {} },
            required: ["metric", "comparison", "band", "reAlert"],
          },
        },
        required: ["name"],
      }),
    );
    expect(rules(before, after, "breaking")).toEqual([]);
  });

  it("the same, one level deeper — a new optional object inside an old optional one", () => {
    const nested = (extra: Record<string, unknown>) =>
      spec(
        bodyWith({
          type: "object",
          properties: { window: { type: "object", properties: { from: {}, ...extra } } },
        }),
      );
    const before = nested({});
    const after = nested({
      alert: { type: "object", properties: { band: {} }, required: ["band"] },
    });
    expect(rules(before, after, "breaking")).toEqual([]);
  });

  it("an identical document is silent", () => {
    const same = spec(responseWith({ type: "object", properties: { id: {} } }));
    expect(compareSpecs(same, structuredClone(same))).toEqual([]);
    expect(formatChanges([])).toBe("No contract changes.\n");
  });
});

/**
 * The two enum directions, which are OPPOSITE (#21 AC8).
 *
 * ⚠️ This is where the milestone's own acceptance criteria are wrong, and the
 * implementation follows the correct taxonomy rather than the text. Recorded
 * here rather than only in the merge request, because a future reader meeting
 * the AC and the code will need to know which was decided and why.
 *
 * AC2 lists "a narrowed response enum" as breaking and AC8 says an added value
 * "passes for a response and fails for a request enum". Both are inverted:
 *
 * - A **response** enum GAINING a value breaks a client that switches
 *   exhaustively over it. Losing one cannot break anybody — the client handles
 *   a superset.
 * - A **request** enum LOSING a value breaks a client that sends it. Gaining
 *   one cannot break anybody — the server accepts more.
 *
 * oasdiff classifies exactly this way: `response-property-enum-value-added` and
 * `request-property-enum-value-removed` are breaking, while their opposites are
 * informational. Implementing the ACs literally would have produced a gate that
 * fails on safe changes and passes on unsafe ones — the "cries wolf" failure
 * the task's own risk note says gets a gate switched off.
 *
 * All four transitions are REPORTED either way, so nothing is invisible in
 * whichever direction this is finally ruled.
 */
describe("enum directions are opposite (#21 AC8)", () => {
  const withResponseEnum = (values: string[]) =>
    spec(responseWith({ type: "object", properties: { status: { enum: values } } }));
  const withRequestEnum = (values: string[]) =>
    spec(bodyWith({ type: "object", properties: { method: { enum: values } } }));

  it("🔒 a RESPONSE enum gaining a value is breaking", () => {
    const changes = compareSpecs(
      withResponseEnum(["pending", "paid"]),
      withResponseEnum(["pending", "paid", "refunded"]),
    );
    expect(changesOf(changes, "breaking").map((c) => c.rule)).toEqual([
      "response-property-enum-value-added",
    ]);
    expect(changesOf(changes, "breaking")[0]?.detail).toContain("refunded");
  });

  it("a RESPONSE enum losing a value is informational", () => {
    const changes = compareSpecs(
      withResponseEnum(["pending", "paid", "refunded"]),
      withResponseEnum(["pending", "paid"]),
    );
    expect(changesOf(changes, "breaking")).toEqual([]);
    expect(changesOf(changes, "info").map((c) => c.rule)).toEqual([
      "response-property-enum-value-removed",
    ]);
  });

  it("🔒 a REQUEST enum losing a value is breaking", () => {
    const changes = compareSpecs(withRequestEnum(["card", "paypal"]), withRequestEnum(["card"]));
    expect(changesOf(changes, "breaking").map((c) => c.rule)).toEqual([
      "request-property-enum-value-removed",
    ]);
    expect(changesOf(changes, "breaking")[0]?.detail).toContain("paypal");
  });

  it("a REQUEST enum gaining a value is informational", () => {
    const changes = compareSpecs(withRequestEnum(["card"]), withRequestEnum(["card", "paypal"]));
    expect(changesOf(changes, "breaking")).toEqual([]);
    expect(changesOf(changes, "info").map((c) => c.rule)).toEqual([
      "request-property-enum-value-added",
    ]);
  });

  it("a PARAMETER enum losing a value is breaking, like any other request enum", () => {
    // The sort allow-list is exactly this shape, and dropping an alias from it
    // is the most likely real instance of this rule in this codebase.
    const before = spec({
      responses: {},
      parameters: [{ name: "sort", in: "query", schema: { enum: ["createdAt", "-createdAt"] } }],
    });
    const after = spec({
      responses: {},
      parameters: [{ name: "sort", in: "query", schema: { enum: ["createdAt"] } }],
    });
    expect(rules(before, after, "breaking")).toEqual(["request-parameter-enum-value-removed"]);
  });
});

/**
 * An enum that appears or goes whole (#1304). Before, a field's enum was
 * compared only when both sides declared one, so dropping it printed nothing in
 * either direction, and a bound that replaced it was read alone as a narrowing:
 * M76 T76.5 opened the order line's `kind` from three names to any a module
 * adds, and `maxLength: 64` on it printed as BREAKING.
 */
describe("🔴 an enum that appears or goes whole is a change (#1304)", () => {
  const withResponse = (status: unknown) =>
    spec(responseWith({ type: "object", properties: { status } }));
  const withRequest = (kind: unknown) => spec(bodyWith({ type: "object", properties: { kind } }));
  const KINDS = { type: "string", enum: ["PHYSICAL", "DIGITAL", "SERVICE"] };

  it("🔒 a RESPONSE field that stops being an enum is breaking: it may now carry anything", () => {
    const changes = compareSpecs(withResponse(KINDS), withResponse({ type: "string" }));
    expect(changesOf(changes, "breaking").map((c) => c.rule)).toEqual([
      "response-property-became-not-enum",
    ]);
    expect(changesOf(changes, "breaking")[0]?.detail).toContain("`SERVICE`");
  });

  it("a REQUEST field that stops being an enum is informational, and said", () => {
    const changes = compareSpecs(withRequest(KINDS), withRequest({ type: "string" }));
    expect(changesOf(changes, "breaking")).toEqual([]);
    expect(changesOf(changes, "info").map((c) => c.rule)).toEqual([
      "request-property-became-not-enum",
    ]);
  });

  it("🔒 a REQUEST field that becomes an enum is breaking, as oasdiff's request-property-became-enum", () => {
    expect(rules(withRequest({ type: "string" }), withRequest(KINDS), "breaking")).toEqual([
      "request-property-became-enum",
    ]);
  });

  it("a RESPONSE field that becomes an enum is informational", () => {
    const changes = compareSpecs(withResponse({ type: "string" }), withResponse(KINDS));
    expect(changesOf(changes, "breaking")).toEqual([]);
    expect(changesOf(changes, "info").map((c) => c.rule)).toEqual([
      "response-property-became-enum",
    ]);
  });

  it("🔒 a PARAMETER that becomes an enum is breaking, like any other request enum", () => {
    const at = (schema: unknown) =>
      spec({ responses: {}, parameters: [{ name: "sort", in: "query", schema }] });
    expect(
      rules(at({ type: "string" }), at({ enum: ["createdAt", "-createdAt"] }), "breaking"),
    ).toEqual(["request-parameter-became-enum"]);
  });

  it("a field removed with its enum is the removal alone", () => {
    const before = spec(responseWith({ type: "object", properties: { status: KINDS, id: {} } }));
    const after = spec(responseWith({ type: "object", properties: { id: {} } }));
    const fired = compareSpecs(before, after).map((c) => c.rule);
    expect(fired.filter((rule) => rule.includes("enum"))).toEqual([]);
  });

  it("a new field with an enum is the addition alone", () => {
    const before = spec(bodyWith({ type: "object", properties: { id: {} } }));
    const after = spec(bodyWith({ type: "object", properties: { id: {}, kind: KINDS } }));
    const fired = compareSpecs(before, after).map((c) => c.rule);
    expect(fired.filter((rule) => rule.includes("enum"))).toEqual([]);
  });

  it("an enum replaced by bounds every old value fits narrows nothing (the T76.5 case)", () => {
    const changes = compareSpecs(
      withRequest(KINDS),
      withRequest({ type: "string", minLength: 1, maxLength: 64 }),
    );
    expect(changesOf(changes, "breaking")).toEqual([]);
    expect(
      changesOf(changes, "info")
        .map((c) => c.rule)
        .sort(),
    ).toEqual([
      "request-property-became-not-enum",
      "request-property-max-length-set",
      "request-property-min-length-set",
    ]);
    expect(changesOf(changes, "info").find((c) => c.rule.includes("max"))?.detail).toContain(
      "every value its old enum listed still fits",
    );
  });

  it("🔒 a bound an old value does not fit is still a narrowing", () => {
    // `PHYSICAL` is eight characters.
    const changes = compareSpecs(withRequest(KINDS), withRequest({ type: "string", maxLength: 7 }));
    expect(changesOf(changes, "breaking").map((c) => c.rule)).toEqual([
      "request-property-max-length-set",
    ]);
  });

  it("a numeric bound on a numeric enum is judged by value, and one that excludes a value narrows", () => {
    const quantity = (schema: Record<string, unknown>) => withRequest(schema);
    const levels = { type: "integer", enum: [1, 2, 3] };
    expect(rules(quantity(levels), quantity({ ...levels, maximum: 3 }), "breaking")).toEqual([]);
    expect(rules(quantity(levels), quantity({ ...levels, maximum: 2 }), "breaking")).toEqual([
      "request-property-max-set",
    ]);
  });
});

describe("🔒 AC7 — one change reads as one line", () => {
  it("reports the outermost removed field, not its descendants", () => {
    // Measured, not supposed. Renaming `entries` to `items` on the real entry
    // list produced 45 breaking lines through the real generator — one change
    // and forty-four of its own descendants. AC7 asks for a message legible
    // without opening the diff, and forty-five lines IS a diff.
    const shape = (name: string) => ({
      type: "object",
      properties: {
        [name]: {
          type: "array",
          items: {
            type: "object",
            properties: { id: {}, author: { type: "object", properties: { id: {}, name: {} } } },
          },
        },
      },
    });
    const changes = compareSpecs(
      spec(responseWith(shape("entries"))),
      spec(responseWith(shape("items"))),
    );
    const breaking = changesOf(changes, "breaking");
    expect(breaking).toHaveLength(1);
    expect(breaking[0]?.detail).toContain("`entries`");
    expect(changesOf(changes, "info")).toHaveLength(1);
  });

  it("still reports siblings separately — collapsing is by ANCESTRY, not by count", () => {
    // The failure mode of the fix: swallowing unrelated removals because they
    // happen to arrive together. Two sibling fields are two findings.
    const changes = compareSpecs(
      spec(responseWith({ type: "object", properties: { a: {}, b: {}, c: {} } })),
      spec(responseWith({ type: "object", properties: { c: {} } })),
    );
    expect(changesOf(changes, "breaking")).toHaveLength(2);
  });

  it("does not mistake a prefix for an ancestor", () => {
    // `entryCount` starts with `entry`, and is not beneath it.
    const changes = compareSpecs(
      spec(responseWith({ type: "object", properties: { entry: {}, entryCount: {} } })),
      spec(responseWith({ type: "object", properties: {} })),
    );
    expect(changesOf(changes, "breaking")).toHaveLength(2);
  });
});

describe("when in doubt, do not fail", () => {
  it("reports an unrecognised change as unclassified and non-blocking", () => {
    const before = spec({ responses: { "200": {} }, summary: "Old" });
    const after = spec({ responses: { "200": {} }, summary: "New" });
    const changes = compareSpecs(before, after);
    expect(changesOf(changes, "breaking")).toEqual([]);
    expect(changesOf(changes, "unclassified").map((c) => c.rule)).toEqual(["unclassified"]);
    // Non-blocking is the whole point: a gate that cries wolf gets switched
    // off, and then it protects nothing at all.
    expect(verdict(changes).exitCode).toBe(0);
  });

  it("a request property that disappears is reported but does not fail", () => {
    const before = spec(bodyWith({ type: "object", properties: { a: {}, b: {} } }));
    const after = spec(bodyWith({ type: "object", properties: { a: {} } }));
    expect(rules(before, after, "breaking")).toEqual([]);
    expect(rules(before, after, "info")).toEqual(["request-property-removed"]);
  });

  it("survives an empty or malformed document rather than throwing", () => {
    expect(() => compareSpecs(undefined, undefined)).not.toThrow();
    expect(compareSpecs({}, {})).toEqual([]);
    expect(compareSpecs({ paths: {} }, undefined)).toEqual([]);
  });
});

describe("🔴 a $ref is resolved against the DOCUMENT (#1109)", () => {
  /** A document with components beside its one operation. */
  const withComponents = (
    operation: Record<string, unknown>,
    schemas: Record<string, unknown>,
  ) => ({
    openapi: "3.0.3",
    paths: { "/things": { get: operation } },
    components: { schemas },
  });
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

  it("a response field removed INSIDE a component is the break it would be inline", () => {
    // Until #1109 the resolver was handed the OPERATION instead of the document,
    // so a reference never resolved, both sides read as empty, and this came
    // out as "unclassified — review by hand" rather than as the break it is.
    const before = withComponents(responseWith(ref("Thing")), {
      Thing: { type: "object", properties: { id: {}, name: {} } },
    });
    const after = withComponents(responseWith(ref("Thing")), {
      Thing: { type: "object", properties: { id: {} } },
    });
    expect(rules(before, after, "breaking")).toEqual(["response-property-removed"]);
    expect(rules(before, after, "unclassified")).toEqual([]);
  });

  it("a request property removed inside a component is reported by name", () => {
    const before = withComponents(bodyWith(ref("Input")), {
      Input: { type: "object", properties: { a: {}, b: {} } },
    });
    const after = withComponents(bodyWith(ref("Input")), {
      Input: { type: "object", properties: { a: {} } },
    });
    expect(rules(before, after, "info")).toEqual(["request-property-removed"]);
  });

  it("an unchanged schema moved into a shared component is no change at all — even a recursive one", () => {
    // The #1109 shape: `computed` was inline, carrying its own self-reference,
    // and became a reference to a component with the same body.
    const computation = {
      type: ["object", "null"],
      properties: { op: { enum: ["concat", "sum"] }, args: { items: { anyOf: [ref("c")] } } },
    };
    const before = withComponents(
      bodyWith({ type: "object", properties: { computed: computation } }),
      {},
    );
    const after = withComponents(bodyWith({ type: "object", properties: { computed: ref("c") } }), {
      c: computation,
    });
    expect(compareSpecs(before, after)).toEqual([]);
  });
});

describe("🔴 bounds and nullability are classified, not left to a reviewer (#1122)", () => {
  // #1058 put `minProperties: 1` on 32 request bodies, so an empty PATCH that
  // used to answer 200 answers 400, and all 32 printed as "unclassified". Each
  // row below is one oasdiff rule, and the reverse movement of every breaking
  // row is its own row, informational: AC3 is that the reverse is never
  // unclassified.

  /** Where a bound sits: on the body itself, on one of its properties, or on a parameter. */
  type Site = "body" | "property" | "parameter" | "response-property";

  function pair(site: Site, keyword: string, before?: number, after?: number) {
    const bound = (value?: number) => (value === undefined ? {} : { [keyword]: value });
    const leaf = (value?: number) => {
      const type = /Items/.test(keyword) ? "array" : /Length/.test(keyword) ? "string" : "number";
      return { type, ...bound(value) };
    };
    const at = (value?: number) => {
      switch (site) {
        case "body":
          return bodyWith({ type: "object", properties: { name: {} }, ...bound(value) });
        case "property":
          return bodyWith({ type: "object", properties: { name: leaf(value) } });
        case "parameter":
          return {
            responses: { "200": {} },
            parameters: [{ name: "q", in: "query", schema: leaf(value) }],
          };
        case "response-property":
          return responseWith({ type: "object", properties: { name: leaf(value) } });
      }
    };
    return [spec(at(before)), spec(at(after))] as const;
  }

  const TABLE: [
    Site,
    string,
    number | undefined,
    number | undefined,
    string,
    "breaking" | "info",
  ][] = [
    // AC1 — the request side: a tightening breaks a sender.
    ["body", "minProperties", undefined, 1, "request-body-min-properties-set", "breaking"],
    ["body", "minProperties", 1, 2, "request-body-min-properties-increased", "breaking"],
    ["body", "maxProperties", undefined, 5, "request-body-max-properties-set", "breaking"],
    ["body", "maxProperties", 5, 4, "request-body-max-properties-decreased", "breaking"],
    ["property", "minItems", 1, 2, "request-property-min-items-increased", "breaking"],
    ["property", "minLength", 1, 3, "request-property-min-length-increased", "breaking"],
    ["property", "minimum", 0, 1, "request-property-min-increased", "breaking"],
    ["property", "maxItems", 10, 5, "request-property-max-items-decreased", "breaking"],
    ["property", "maxLength", 200, 100, "request-property-max-length-decreased", "breaking"],
    ["property", "maximum", 100, 50, "request-property-max-decreased", "breaking"],
    ["property", "maxLength", undefined, 100, "request-property-max-length-set", "breaking"],
    ["property", "exclusiveMinimum", 0, 1, "request-property-exclusive-min-increased", "breaking"],
    ["parameter", "maxLength", 200, 100, "request-parameter-max-length-decreased", "breaking"],
    ["parameter", "minimum", 1, 2, "request-parameter-min-increased", "breaking"],
    // AC3 — the same movements reversed loosen the request, and are additive.
    ["body", "minProperties", 1, undefined, "request-body-min-properties-unset", "info"],
    ["body", "minProperties", 2, 1, "request-body-min-properties-decreased", "info"],
    ["body", "maxProperties", 5, undefined, "request-body-max-properties-unset", "info"],
    ["body", "maxProperties", 4, 5, "request-body-max-properties-increased", "info"],
    ["property", "minItems", 2, 1, "request-property-min-items-decreased", "info"],
    ["property", "minLength", 3, 1, "request-property-min-length-decreased", "info"],
    ["property", "minimum", 1, 0, "request-property-min-decreased", "info"],
    ["property", "maxItems", 5, 10, "request-property-max-items-increased", "info"],
    ["property", "maxLength", 100, 200, "request-property-max-length-increased", "info"],
    ["property", "maximum", 50, 100, "request-property-max-increased", "info"],
    ["property", "maxLength", 100, undefined, "request-property-max-length-unset", "info"],
    ["parameter", "maxLength", 100, 200, "request-parameter-max-length-increased", "info"],
    ["parameter", "minimum", 2, 1, "request-parameter-min-decreased", "info"],
    // The response side is the mirror: a LOOSENED promise breaks a receiver.
    [
      "response-property",
      "maxLength",
      100,
      200,
      "response-property-max-length-increased",
      "breaking",
    ],
    [
      "response-property",
      "maxLength",
      100,
      undefined,
      "response-property-max-length-unset",
      "breaking",
    ],
    ["response-property", "minItems", 1, 0, "response-property-min-items-decreased", "breaking"],
    ["response-property", "maxLength", 200, 100, "response-property-max-length-decreased", "info"],
    ["response-property", "minItems", 0, 1, "response-property-min-items-increased", "info"],
  ];

  it.each(TABLE)("%s %s %s → %s is %s (%s)", (site, keyword, before, after, rule, severity) => {
    const [b, a] = pair(site, keyword, before, after);
    expect(rules(b, a, severity)).toEqual([rule]);
    expect(rules(b, a, severity === "breaking" ? "info" : "breaking")).toEqual([]);
    expect(rules(b, a, "unclassified")).toEqual([]);
  });

  it("the #1058 shape exactly: an empty PATCH body is refused", () => {
    const before = spec(bodyWith({ type: "object", properties: { title: {}, body: {} } }));
    const after = spec(
      bodyWith({ type: "object", properties: { title: {}, body: {} }, minProperties: 1 }),
    );
    const changes = compareSpecs(before, after);
    expect(changesOf(changes, "breaking").map((change) => change.detail)).toEqual([
      "request body `minProperties` unset → 1",
    ]);
    expect(verdict(changes).exitCode).toBe(1);
  });

  const nullable = (node: Record<string, unknown>) => ({
    type: "object",
    properties: { name: node },
  });

  it("🔒 AC2 — a response field that may now be null is breaking, in either spelling", () => {
    const before = spec(responseWith(nullable({ type: "string" })));
    for (const now of [{ type: ["string", "null"] }, { type: "string", nullable: true }]) {
      const after = spec(responseWith(nullable(now)));
      expect(rules(before, after, "breaking")).toEqual(["response-property-became-nullable"]);
    }
  });

  it("a response field that may no longer be null is informational", () => {
    const before = spec(responseWith(nullable({ type: ["string", "null"] })));
    const after = spec(responseWith(nullable({ type: "string" })));
    expect(rules(before, after, "info")).toEqual(["response-property-became-not-nullable"]);
    expect(rules(before, after, "breaking")).toEqual([]);
  });

  it("a request field that stops admitting null breaks a sender; one that starts is additive", () => {
    const open = spec(bodyWith(nullable({ type: ["string", "null"] })));
    const closed = spec(bodyWith(nullable({ type: "string" })));
    expect(rules(open, closed, "breaking")).toEqual(["request-property-became-not-nullable"]);
    expect(rules(closed, open, "info")).toEqual(["request-property-became-nullable"]);
    expect(rules(closed, open, "breaking")).toEqual([]);
  });

  it("a response body that may now be null is the body's rule, not a property's", () => {
    const before = spec(responseWith({ type: "object" }));
    const after = spec(responseWith({ type: ["object", "null"] }));
    expect(rules(before, after, "breaking")).toEqual(["response-body-became-nullable"]);
  });

  it("an untyped node gaining a type is not read as a nullability change", () => {
    // An untyped node admits null too, but what changed is its TYPE, which no
    // rule here classifies. Calling it "became not nullable" would be a false
    // positive; it stays unclassified and non-blocking.
    const before = spec(bodyWith(nullable({ description: "anything" })));
    const after = spec(bodyWith(nullable({ type: "string", description: "anything" })));
    expect(rules(before, after, "breaking")).toEqual([]);
    expect(rules(before, after, "unclassified")).toEqual(["unclassified"]);
  });

  it("🔴 #1131's respelling — `nullable: true` to a type union — is no change at all", () => {
    // 54 nodes moved from the 3.0 spelling to 3.1's, and 13 operations printed
    // as "unclassified — review by hand". Same values, same node.
    const before = spec(responseWith(nullable({ type: "integer", nullable: true, minimum: 0 })));
    const after = spec(responseWith(nullable({ type: ["null", "integer"], minimum: 0 })));
    expect(compareSpecs(before, after)).toEqual([]);
  });

  it("a PROPERTY named `nullable` is a field like any other, not the keyword", () => {
    const before = spec(
      responseWith({ type: "object", properties: { nullable: { type: "string" } } }),
    );
    const after = spec(
      responseWith({ type: "object", properties: { nullable: { type: "integer" } } }),
    );
    expect(rules(before, after, "unclassified")).toEqual(["unclassified"]);
  });

  it("a response field that is no longer promised breaks a client generated to rely on it", () => {
    const optional = spec(responseWith({ type: "object", properties: { id: {}, name: {} } }));
    const promised = spec(
      responseWith({ type: "object", properties: { id: {}, name: {} }, required: ["name"] }),
    );
    expect(rules(promised, optional, "breaking")).toEqual(["response-property-became-optional"]);
    // #407's shape: thirteen fields every answer carried became required. It
    // printed as unclassified; it is additive.
    expect(rules(optional, promised, "info")).toEqual(["response-property-became-required"]);
    expect(rules(optional, promised, "unclassified")).toEqual([]);
  });
});

/**
 * An `operationId` is a generated client's function name (#1132).
 *
 * oasdiff's default for `api-operation-id-removed` is INFO. It is raised here,
 * as oasdiff documents for a team whose clients are generated: the panel is
 * one, and a rename stops it compiling.
 */
describe("🔴 an operationId is contract (#1132)", () => {
  const named = (operationId?: string) =>
    spec({ ...responseWith({ type: "object" }), ...(operationId ? { operationId } : {}) });

  it("a renamed operationId is breaking, and the line names both", () => {
    const changes = compareSpecs(named("listThings"), named("getThings"));
    expect(changesOf(changes, "breaking")).toEqual([
      expect.objectContaining({
        rule: "api-operation-id-removed",
        detail: expect.stringContaining("`listThings` renamed to `getThings`"),
      }),
    ]);
  });

  it("a removed operationId is breaking", () => {
    expect(rules(named("listThings"), named(), "breaking")).toEqual(["api-operation-id-removed"]);
  });

  it("an operationId added where there was none is informational, not unclassified", () => {
    const changes = compareSpecs(named(), named("listThings"));
    expect(changesOf(changes, "breaking")).toEqual([]);
    expect(changesOf(changes, "unclassified")).toEqual([]);
    expect(changesOf(changes, "info").map((change) => change.rule)).toEqual([
      "api-operation-id-added",
    ]);
  });

  it("an unchanged operationId is silent", () => {
    expect(compareSpecs(named("listThings"), named("listThings"))).toEqual([]);
  });
});

describe("the verdict and the report", () => {
  const breakingPair = () => {
    const before = spec(responseWith({ type: "object", properties: { id: {}, name: {} } }));
    const after = spec(responseWith({ type: "object", properties: { id: {} } }));
    return compareSpecs(before, after);
  };

  it("fails on a breaking change, and names BOTH ways through — and what each means", () => {
    const result = verdict(breakingPair());
    expect(result.exitCode).toBe(1);
    expect(result.summary).toContain("`breaking-change`");
    expect(result.summary).toContain("`gate-override::spec-diff`");
  });

  it("🔒 AC3 — the label exits 0 and STILL reports the changes", () => {
    // The label makes a breaking change a decision somebody recorded, not one
    // nobody can see. A gate that goes silent under its own escape hatch is an
    // escape hatch that deletes the evidence.
    const changes = breakingPair();
    const result = verdict(changes, { acceptedBy: "breaking-change" });
    expect(result.exitCode).toBe(0);
    expect(result.breaking).toHaveLength(1);
    expect(result.summary).toContain("DECISION");
    expect(formatChanges(changes)).toContain("BREAKING");
  });

  it("🔴 #748 — an override with no issue cited is refused, so it is always traceable", () => {
    for (const description of [undefined, "", "just a false positive, trust me", "see #"]) {
      const result = verdict(breakingPair(), { acceptedBy: "false-positive", description });
      expect(result.exitCode, String(description)).toBe(1);
      expect(result.summary).toContain("spec-diff false positive: #<issue>");
    }
  });

  it("#748 — an override citing its defect passes, and says it is NOT a decision", () => {
    const result = verdict(breakingPair(), {
      acceptedBy: "false-positive",
      description: "## Summary\nSpec-diff false positive: #1122 — minProperties is not classified.",
    });
    expect(result.exitCode).toBe(0);
    expect(result.summary).toContain("FALSE POSITIVE (#1122)");
    expect(result.summary).not.toContain("DECISION");
  });

  it("#748 — a decision needs no citation, and an override is not read as one", () => {
    // The two labels answer different questions, and the summary is where a
    // reviewer sees which one passed the gate.
    const decided = verdict(breakingPair(), { acceptedBy: "breaking-change" });
    const overridden = verdict(breakingPair(), {
      acceptedBy: "false-positive",
      description: "spec-diff false positive: #744",
    });
    expect(decided.summary).not.toEqual(overridden.summary);
    expect(decided.summary).toContain("owner-approved");
  });

  it("AC2/AC7 — every line names the path, the operation and the change", () => {
    const report = formatChanges(breakingPair());
    expect(report).toContain("GET /things");
    expect(report).toContain("no longer returns `name`");
    expect(report).toContain("[response-property-removed]");
  });

  it("is deterministic, so the CI log is diffable", () => {
    const before = {
      paths: { "/b": { get: { responses: {} } }, "/a": { get: { responses: {} } } },
    };
    const after = { paths: {} };
    const once = compareSpecs(before, after).map((c) => c.path);
    expect(once).toEqual(["/a", "/b"]);
    expect(compareSpecs(before, after)).toEqual(compareSpecs(before, after));
  });
});

describe("🔒 a green that means 'not measured' must say so", () => {
  /**
   * The no-base path, executed rather than described.
   *
   * When the merge base carries no spec — the first merge request after T49.6
   * landed, or a shallow clone that does not contain the base — there is nothing
   * to compare and the gate passes. That is deliberate: failing would punish a
   * CI configuration problem as though it were an API change nobody made, and a
   * gate that fails for reasons unrelated to its subject is a gate somebody
   * switches off, after which it protects nothing.
   *
   * But a bare exit 0 is indistinguishable from "measured, and fine" — which is
   * this milestone's recurring defect arriving inside the tool built to detect
   * it. So the message is the load-bearing half, and it is the half most likely
   * to be deleted by somebody tidying a no-op path. This test is why it cannot
   * be: the exit code and the message are asserted together, because either one
   * alone is the bug.
   */
  it("passes on a base with no spec, and says it is not a result", () => {
    const result = spawnSync(
      "npx",
      ["tsx", "scripts/spec-diff/run.ts", "--base", "4b825dc642cb6eb9a060e54bf8d69288fbee4904"],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    // The empty tree object: a real ref that certainly contains no spec, so
    // this exercises the branch without depending on the repository's history.
    expect(result.status, "a missing base spec must not fail somebody's pipeline").toBe(0);
    const output = `${result.stdout}${result.stderr}`;
    expect(output).toContain("Nothing to compare against");
    expect(
      output,
      "an exit 0 with no such message reads as 'no breaking changes' when nothing was compared",
    ).toMatch(/not a contract check result/i);
  });
});

describe("an experimental operation (M75 T75.1 AC2)", () => {
  const stable = responseWith({ type: "object", properties: { id: { type: "string" } } });
  const without = responseWith({ type: "object", properties: {} });
  const experimental = { "x-stability": "experimental" };

  it("a break of a stable operation fails, and the same break of an experimental one is reported and passes", () => {
    expect(verdict(compareSpecs(spec(stable), spec(without))).exitCode).toBe(1);
    const changes = compareSpecs(
      spec({ ...stable, ...experimental }),
      spec({ ...without, ...experimental }),
    );
    expect(changesOf(changes, "breaking")).toEqual([]);
    expect(changesOf(changes, "info").map((change) => change.detail)).toEqual([
      expect.stringContaining("(experimental: allowed in a minor release)"),
    ]);
    expect(verdict(changes).exitCode).toBe(0);
  });

  it("is judged by what the base promised: marking an operation experimental does not excuse breaking it", () => {
    const changes = compareSpecs(spec(stable), spec({ ...without, ...experimental }));
    expect(
      changesOf(changes, "breaking")
        .map((change) => change.rule)
        .sort(),
    ).toEqual(["api-stability-decreased", "response-property-removed"].sort());
  });

  it("withdrawing the promise alone is a break, and making it is not", () => {
    expect(rules(spec(stable), spec({ ...stable, ...experimental }), "breaking")).toEqual([
      "api-stability-decreased",
    ]);
    const promoted = compareSpecs(spec({ ...stable, ...experimental }), spec(stable));
    expect(promoted.map((change) => [change.rule, change.severity])).toEqual([
      ["api-stability-increased", "info"],
    ]);
  });

  it("may be removed, alone or with its path; a path with one stable operation may not", () => {
    const both = (get: Record<string, unknown>, post: Record<string, unknown>) => ({
      openapi: "3.0.3",
      paths: { "/things": { get, post } },
    });
    const empty = { openapi: "3.0.3", paths: {} };
    const exp = { ...stable, ...experimental };
    expect(verdict(compareSpecs(both(exp, exp), empty)).exitCode).toBe(0);
    expect(verdict(compareSpecs(both(exp, stable), empty)).exitCode).toBe(1);
    expect(verdict(compareSpecs(both(exp, stable), both(exp, stable))).exitCode).toBe(0);
    const gone = compareSpecs(both(exp, stable), {
      openapi: "3.0.3",
      paths: { "/things": { post: stable } },
    });
    expect(gone.map((change) => [change.rule, change.severity, change.operation])).toEqual([
      ["api-operation-removed", "info", "GET"],
    ]);
    expect(
      rules(
        both(exp, stable),
        { openapi: "3.0.3", paths: { "/things": { get: exp } } },
        "breaking",
      ),
    ).toEqual(["api-operation-removed"]);
  });
});

describe("--against-release: the spec a release published (M75 T75.1 AC3)", () => {
  const released = spec(responseWith({ type: "object", properties: { id: { type: "string" } } }));
  const ASSET = "https://gitlab.test/api/v4/projects/7/packages/generic/release/1.0.0/openapi.json";

  /** A GitLab that answers from a table, and records what it was asked with. */
  function gitlab(answers: Record<string, { status: number; body?: unknown }>) {
    const asked: { url: string; headers: unknown }[] = [];
    const fake = ((url: string, init?: { headers?: unknown }) => {
      asked.push({ url, headers: init?.headers });
      const answer = answers[url] ?? { status: 404 };
      return Promise.resolve(
        new Response(JSON.stringify(answer.body ?? {}), { status: answer.status }),
      );
    }) as unknown as typeof fetch;
    return {
      asked,
      source: {
        api: "https://gitlab.test/api/v4",
        project: "7",
        headers: { "JOB-TOKEN": "t" },
        fetch: fake,
      },
    };
  }
  const release = (links: unknown[]) => ({
    status: 200,
    body: { tag_name: "v1.0.0", assets: { links } },
  });

  it("reads the release, then the asset it links, with the credential on both", async () => {
    const { asked, source } = gitlab({
      "https://gitlab.test/api/v4/projects/7/releases/v1.0.0": release([
        { name: "recipe.schema.json", url: "https://gitlab.test/other" },
        { name: SPEC_ASSET, url: ASSET },
      ]),
      [ASSET]: { status: 200, body: released },
    });
    expect(await releaseSpec("v1.0.0", source)).toEqual({
      kind: "found",
      tag: "v1.0.0",
      spec: released,
    });
    expect(asked.map((request) => request.url)).toEqual([
      "https://gitlab.test/api/v4/projects/7/releases/v1.0.0",
      ASSET,
    ]);
    expect(asked.every((request) => (request.headers as Record<string, string>)["JOB-TOKEN"])).toBe(
      true,
    );
  });

  it("fails a stable break against the released spec, as it does against a merge base", async () => {
    const { source } = gitlab({
      "https://gitlab.test/api/v4/projects/7/releases/permalink/latest": release([
        { name: SPEC_ASSET, url: ASSET },
      ]),
      [ASSET]: { status: 200, body: released },
    });
    const found = await releaseSpec("latest", source);
    if (found.kind !== "found") throw new Error("expected a release");
    const now = spec(responseWith({ type: "object", properties: {} }));
    expect(verdict(compareSpecs(found.spec, now)).exitCode).toBe(1);
    expect(verdict(compareSpecs(found.spec, now), { acceptedBy: "breaking-change" }).exitCode).toBe(
      0,
    );
    expect(verdict(compareSpecs(found.spec, released)).exitCode).toBe(0);
  });

  it("answers `latest` before the first release, and refuses everything else it cannot read", async () => {
    expect(await releaseSpec("latest", gitlab({}).source)).toEqual({ kind: "no-release" });
    await expect(releaseSpec("v9.9.9", gitlab({}).source)).rejects.toThrow(/answered 404/);
    const noAsset = gitlab({
      "https://gitlab.test/api/v4/projects/7/releases/v1.0.0": release([]),
    });
    await expect(releaseSpec("v1.0.0", noAsset.source)).rejects.toThrow(
      /carries no `openapi.json`/,
    );
    const lost = gitlab({
      "https://gitlab.test/api/v4/projects/7/releases/v1.0.0": release([
        { name: SPEC_ASSET, url: ASSET },
      ]),
    });
    await expect(releaseSpec("v1.0.0", lost.source)).rejects.toThrow(/could not download/);
    const unreachable = gitlab({
      "https://gitlab.test/api/v4/projects/7/releases/permalink/latest": { status: 500 },
    });
    await expect(releaseSpec("latest", unreachable.source)).rejects.toThrow(/answered 500/);
  });

  it("finds GitLab from CI's variables, and says what is missing", () => {
    expect(sourceFromEnv({})).toMatch(/CI_API_V4_URL and CI_PROJECT_ID/);
    expect(
      sourceFromEnv({ CI_API_V4_URL: "https://g/api/v4/", CI_PROJECT_ID: "7", CI_JOB_TOKEN: "j" }),
    ).toEqual({ api: "https://g/api/v4", project: "7", headers: { "JOB-TOKEN": "j" } });
  });

  it("the runner takes one source, a merge base or a release, never both or neither", () => {
    const run = (...args: string[]) =>
      spawnSync("npx", ["tsx", "scripts/spec-diff/run.ts", ...args], {
        cwd: process.cwd(),
        encoding: "utf8",
        env: { ...process.env, CI_API_V4_URL: "", CI_PROJECT_ID: "" },
      });
    expect(run().status).toBe(2);
    expect(run("--base", "HEAD", "--against-release", "latest").status).toBe(2);
    const noGitlab = run("--against-release", "latest");
    expect(noGitlab.status).toBe(2);
    expect(noGitlab.stderr).toContain("CI_API_V4_URL");
    // A merge base to set aside from is a question about a release only.
    expect(run("--base", "HEAD", "--merge-base", "HEAD").status).toBe(2);
  });
});

describe("breaks the merge base already has are not the branch's (#1417)", () => {
  const change = (over: Partial<SpecChange>): SpecChange => ({
    rule: "response-property-became-nullable",
    severity: "breaking",
    path: "/admin/auth/login",
    operation: "POST",
    detail: "200 response property `admin.email` may now be null",
    ...over,
  });
  const accepted = change({});
  const additive = change({ rule: "request-property-added-optional", severity: "info" });

  it("a break that reads the same against the merge base is inherited, and nothing blocks", () => {
    const split = splitInherited([accepted, additive], [accepted, additive]);
    expect(split.inherited).toEqual([accepted]);
    expect(split.own).toEqual([additive]);
    expect(verdict(split.own).exitCode).toBe(0);
  });

  it("a break of the branch's own is still its own, beside an inherited one", () => {
    const mine = change({ path: "/me/push-devices", detail: "request property `keys` removed" });
    const split = splitInherited([accepted, mine], [accepted]);
    expect(split.own).toEqual([mine]);
    expect(verdict(split.own).exitCode).toBe(1);
  });

  it("the same place broken differently is not the break that was accepted", () => {
    const further = change({ detail: "200 response property `admin.email` removed" });
    const split = splitInherited([further], [accepted]);
    expect(split.own).toEqual([further]);
    expect(split.inherited).toEqual([]);
  });

  it("with no merge base to read from, every break is the branch's", () => {
    expect(splitInherited([accepted], [])).toEqual({ own: [accepted], inherited: [] });
  });

  it("CI hands the release comparison its merge base", () => {
    const ci = readFileSync(join(process.cwd(), ".gitlab-ci.yml"), "utf8");
    const job = ci.slice(ci.indexOf("\nspec:release:"));
    const script = job.slice(0, job.indexOf("\n  rules:"));
    expect(script).toContain('git fetch --depth=1 origin "$CI_MERGE_REQUEST_DIFF_BASE_SHA"');
    expect(script).toContain("--against-release latest $BASE $ALLOW");
  });
});

describe("🔴 the verdict is on the first screen, whatever was added", () => {
  /**
   * Against v1.0.1 the report was about 8 900 additive lines, and the job log
   * was cut above the inherited list and the verdict (`spec:release`, pipeline
   * 8656). A long additive section is now a count by rule and its first rows;
   * nothing else is ever shortened.
   */
  const row = (over: Partial<SpecChange>): SpecChange => ({
    rule: "response-property-added",
    severity: "info",
    path: "/things",
    operation: "GET",
    detail: "200 response also returns `x`",
    ...over,
  });
  const added = (count: number): SpecChange[] =>
    Array.from({ length: count }, (_, i) => row({ detail: `200 response also returns \`p${i}\`` }));
  const linesOf = (report: string) => report.split("\n").filter((l) => l !== "");

  it("a long additive section is counted by rule and sampled, and says how to see it all", () => {
    const changes = [
      ...added(500),
      row({ rule: "api-path-added", operation: "—", path: "/new", detail: "a new path" }),
    ];
    const report = formatChanges(changes, { sample: 10 });
    expect(report).toContain("Additive / informational (501), by rule:");
    expect(report).toContain("  500  response-property-added");
    expect(report).toContain("    1  api-path-added");
    expect(report).toContain("The first 10 of the 501:");
    expect(report).toContain("… and 491 more, not printed.");
    expect(report).toContain("--all");
    // The header, two rules, the sample's title, ten rows and the remainder.
    expect(linesOf(report)).toHaveLength(15);
    expect(report).toContain("`p9`");
    expect(report).not.toContain("`p10`");
  });

  it("at the bound or under it, and with no bound, the section is what it always was", () => {
    const changes = added(10);
    expect(formatChanges(changes, { sample: 10 })).toBe(formatChanges(changes));
    expect(linesOf(formatChanges(added(500)))).toHaveLength(501);
  });

  it("a breaking or an unclassified change is never among the ones left out", () => {
    const breaking = Array.from({ length: 60 }, (_, i) =>
      row({ severity: "breaking", rule: "response-property-removed", detail: `gone b${i}` }),
    );
    const unclassified = Array.from({ length: 60 }, (_, i) =>
      row({ severity: "unclassified", rule: "schema-changed", detail: `moved u${i}` }),
    );
    const report = formatChanges([...breaking, ...unclassified, ...added(500)], { sample: 5 });
    for (let i = 0; i < 60; i += 1) {
      expect(report).toContain(`gone b${i} `);
      expect(report).toContain(`moved u${i} `);
    }
    expect(report.indexOf("BREAKING (60):")).toBe(0);
  });

  it("a break of an experimental operation is additive by severity only, and is printed", () => {
    // It blocks nothing, and it still owes an upgrade note: a sample that left
    // it out would hide the one additive row a caller has to act on.
    const before = spec({ ...responseWith({ type: "object", properties: { id: {}, name: {} } }) });
    const after = spec({ ...responseWith({ type: "object", properties: { id: {} } }) });
    const marked = (document: unknown) => {
      const copy = structuredClone(document) as {
        paths: Record<string, Record<string, Record<string, unknown>>>;
      };
      copy.paths["/things"]!.get!["x-stability"] = "experimental";
      return copy;
    };
    const allowed = compareSpecs(marked(before), marked(after));
    expect(allowed.map((c) => c.severity)).toEqual(["info"]);
    // Sorted last, so the first rows alone would never reach it.
    const report = formatChanges([...added(500), ...allowed], { sample: 3 });
    expect(report).toContain("breaks of an experimental operation (1), each one:");
    expect(report).toContain("no longer returns `name` (experimental: allowed in a minor release)");
    expect(report).toContain("The first 3 of the other 500:");
  });

  it("the inherited breaks are listed whole, and nothing is printed when there are none", () => {
    const inherited = Array.from({ length: 80 }, (_, i) =>
      row({ severity: "breaking", detail: `accepted a${i}` }),
    );
    const report = formatInherited(inherited);
    expect(report).toMatch(
      /^Already on the merge base, accepted there and not counted here \(80\):/,
    );
    expect(linesOf(report)).toHaveLength(81);
    expect(formatInherited([])).toBe("");
  });

  it("the runner bounds the additive list in front of the verdict, and --all lifts the bound", () => {
    // A repository of its own, so that the base is a commit this test wrote:
    // one operation, and a working tree that adds 300 properties to it.
    const repo = mkdtempSync(join(tmpdir(), "spec-diff-"));
    try {
      const git = (...args: string[]) => {
        const done = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.test", ...args], {
          cwd: repo,
          encoding: "utf8",
        });
        expect(done.status, done.stderr).toBe(0);
      };
      const write = (properties: Record<string, unknown>) =>
        writeFileSync(
          join(repo, "openapi.json"),
          JSON.stringify(spec(responseWith({ type: "object", properties }))),
        );
      write({ id: {}, name: {} });
      git("init", "--quiet");
      git("add", "openapi.json");
      git("commit", "--quiet", "--no-verify", "-m", "base");
      write(Object.fromEntries([["id", {}], ...added(300).map((_, i) => [`p${i}`, {}])]));

      const run = (...extra: string[]) =>
        spawnSync(
          join(process.cwd(), "node_modules/.bin/tsx"),
          [
            join(process.cwd(), "scripts/spec-diff/run.ts"),
            "--base",
            "HEAD",
            "--file",
            "openapi.json",
            ...extra,
          ],
          { cwd: repo, encoding: "utf8" },
        );

      const bounded = run();
      expect(bounded.status, bounded.stderr).toBe(1);
      const lines = linesOf(bounded.stdout);
      expect(lines[0]).toBe("BREAKING (1):");
      expect(lines[1]).toContain("no longer returns `name`");
      expect(lines.at(-1)).toMatch(/^1 breaking change\./);
      expect(bounded.stdout).toContain("Additive / informational (300), by rule:");
      expect(bounded.stdout).toContain(`… and ${300 - INFO_SAMPLE} more, not printed.`);
      // The break and its title, the section's header and one rule, the
      // sample's title and rows, the remainder, the verdict.
      expect(lines).toHaveLength(INFO_SAMPLE + 7);

      const whole = run("--all");
      expect(whole.status, whole.stderr).toBe(1);
      expect(whole.stdout).toContain("Additive / informational (300):");
      expect(linesOf(whole.stdout)).toHaveLength(300 + 4);
      expect(linesOf(whole.stdout).at(-1)).toBe(lines.at(-1));
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("an error key is contract (M80 T80.6)", () => {
  const withKeys = (keys?: string[]) => ({
    paths: {},
    ...(keys ? { [ERROR_KEYS_KEY]: keys } : {}),
  });

  it("a key that is gone is breaking, and so is a rename, which is one gone and one new", () => {
    const changes = compareSpecs(
      withKeys(["wallet.insufficient_funds", "auth.refresh_reused"]),
      withKeys(["wallet.not_enough", "auth.refresh_reused"]),
    );
    expect(changesOf(changes, "breaking")).toEqual([
      expect.objectContaining({
        rule: "error-key-removed",
        path: "error.key",
        detail: expect.stringContaining("`wallet.insufficient_funds` is gone"),
      }),
    ]);
    expect(changesOf(changes, "info").map((change) => change.rule)).toEqual(["error-key-added"]);
  });

  it("a new key breaks nobody", () => {
    expect(rules(withKeys(["a.b"]), withKeys(["a.b", "a.c"]), "breaking")).toEqual([]);
    expect(rules(withKeys(["a.b"]), withKeys(["a.b", "a.c"]), "info")).toEqual(["error-key-added"]);
  });

  it("the list appearing is a note: a release that listed none promised none", () => {
    const changes = compareSpecs(withKeys(), withKeys(["a.b", "a.c"]));
    expect(changes).toEqual([
      expect.objectContaining({ rule: "error-keys-listed", severity: "info" }),
    ]);
    expect(changes[0]!.detail).toContain("(2)");
  });

  it("the list disappearing takes every promise with it", () => {
    expect(rules(withKeys(["a.b"]), withKeys(), "breaking")).toEqual(["error-keys-unlisted"]);
  });

  it("the same list, in any order, is no change", () => {
    expect(compareSpecs(withKeys(["a.b", "a.c"]), withKeys(["a.c", "a.b"]))).toEqual([]);
    expect(compareSpecs(withKeys(), withKeys())).toEqual([]);
  });
});

describe("what a webhook receiver is sent is contract (#1246 T7, W3)", () => {
  const ORDER = {
    type: "object",
    additionalProperties: false,
    required: ["orderId", "status"],
    properties: {
      orderId: { type: "string", maxLength: 64 },
      status: { type: "string", enum: ["PLACED", "PAID"] },
    },
  };
  /** A document whose `webhooks` carry these events, each its payload's schema. */
  const withWebhooks = (events: Record<string, unknown>, stability?: "experimental") => ({
    paths: {},
    [WEBHOOKS_KEY]: Object.fromEntries(
      Object.entries(events).map(([key, schema]) => [
        key,
        {
          post: {
            ...(stability ? { "x-stability": stability } : {}),
            requestBody: jsonSchema(schema),
            responses: { "2XX": { description: "Received." } },
          },
        },
      ]),
    ),
  });
  const narrowed = { ...ORDER, required: ["orderId"] };
  const without = {
    ...ORDER,
    required: ["orderId"],
    properties: { orderId: ORDER.properties.orderId },
  };
  const widenedEnum = {
    ...ORDER,
    properties: {
      ...ORDER.properties,
      status: { type: "string", enum: ["PLACED", "PAID", "LOST"] },
    },
  };
  const added = {
    ...ORDER,
    properties: { ...ORDER.properties, total: { type: "integer" } },
  };

  it("an event no longer sent, a property gone or no longer always sent, a new enum value: each breaks a receiver", () => {
    const before = withWebhooks({ "shop.order.placed": ORDER, "shop.order.paid": ORDER });
    expect(rules(before, withWebhooks({ "shop.order.placed": ORDER }), "breaking")).toEqual([
      "webhook-removed",
    ]);
    const base = withWebhooks({ "shop.order.placed": ORDER });
    expect(rules(base, withWebhooks({ "shop.order.placed": without }), "breaking")).toEqual([
      "response-property-removed",
    ]);
    expect(rules(base, withWebhooks({ "shop.order.placed": narrowed }), "breaking")).toEqual([
      "response-property-became-optional",
    ]);
    expect(rules(base, withWebhooks({ "shop.order.placed": widenedEnum }), "breaking")).toEqual([
      "response-property-enum-value-added",
    ]);
    const [change] = changesOf(
      compareSpecs(base, withWebhooks({ "shop.order.placed": without })),
      "breaking",
    );
    expect(change).toMatchObject({ path: "shop.order.placed", operation: "WEBHOOK" });
    expect(change!.detail).toBe("the payload no longer returns `status`");
  });

  it("a new event and a new property break nobody, and a document without webhooks promised none", () => {
    const base = withWebhooks({ "shop.order.placed": ORDER });
    expect(
      rules(base, withWebhooks({ "shop.order.placed": added, "shop.order.paid": ORDER }), "info"),
    ).toEqual(["response-property-added", "webhook-added"]);
    expect(
      changesOf(
        compareSpecs(base, withWebhooks({ "shop.order.placed": added, "shop.order.paid": ORDER })),
        "breaking",
      ),
    ).toEqual([]);
    expect(rules({ paths: {} }, base, "info")).toEqual(["webhook-added"]);
    expect(changesOf(compareSpecs({ paths: {} }, base), "breaking")).toEqual([]);
  });

  it("an event experimental on the base side may change in a minor release, and says so", () => {
    const base = withWebhooks({ "shop.order.placed": ORDER }, "experimental");
    const changes = compareSpecs(
      base,
      withWebhooks({ "shop.order.placed": without }, "experimental"),
    );
    expect(changesOf(changes, "breaking")).toEqual([]);
    expect(changesOf(changes, "info").map((change) => change.detail)).toContain(
      "the payload no longer returns `status` (experimental: allowed in a minor release)",
    );
    expect(changesOf(compareSpecs(base, withWebhooks({})), "breaking")).toEqual([]);
  });
});

describe("🔒 AC4 — the step reads two files and exits", () => {
  it("the runner imports nothing from the application", () => {
    // "It is fast" is a property that decays the first time somebody needs one
    // helper from `src/` — and the moment it does, this step boots the app,
    // needs a database, and stops being something CI can run in two seconds on
    // a branch that changed no route.
    const source = readFileSync(join(process.cwd(), "scripts/spec-diff/run.ts"), "utf8");
    const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]!);
    expect(imports.filter((i) => i.includes("src/"))).toEqual([]);
    expect(imports.every((i) => i.startsWith("node:") || i.startsWith("./"))).toBe(true);
  });
});

describe("a response that is a $ref to components.responses (#91)", () => {
  const envelope = {
    type: "object",
    properties: { error: { type: "object", properties: { code: { type: "string" } } } },
  };

  it("🔴 #91: moving a 429 from inline to a shared response loses nothing, so it breaks nothing", () => {
    const before = {
      paths: { "/things": { get: { responses: { "429": jsonSchema(envelope) } } } },
    };
    const after = {
      paths: {
        "/things": { get: { responses: { "429": { $ref: "#/components/responses/Limited" } } } },
      },
      components: { responses: { Limited: jsonSchema(envelope) } },
    };
    expect(rules(before, after, "breaking")).toEqual([]);
  });

  it("still sees a shared response that drops a property", () => {
    const before = {
      paths: { "/things": { get: { responses: { "429": jsonSchema(envelope) } } } },
    };
    const after = {
      paths: {
        "/things": { get: { responses: { "429": { $ref: "#/components/responses/Limited" } } } },
      },
      components: { responses: { Limited: jsonSchema({ type: "object", properties: {} }) } },
    };
    expect(rules(before, after, "breaking")).toEqual(["response-property-removed"]);
  });
});

describe("a parameter that is a $ref to components.parameters (#87)", () => {
  const header = {
    name: "Accept-Language",
    in: "header",
    required: false,
    schema: { type: "string" },
  };

  it("🔴 #87: a shared optional header is an optional header, not a nameless query parameter", () => {
    const before = { paths: { "/things": { get: { responses: {} } } } };
    const after = {
      paths: {
        "/things": {
          get: { responses: {}, parameters: [{ $ref: "#/components/parameters/Lang" }] },
        },
      },
      components: { parameters: { Lang: header } },
    };
    const [change, ...rest] = changesOf(compareSpecs(before, after), "info");
    expect(rest).toEqual([]);
    expect(change?.detail).toContain("header:Accept-Language");
  });

  it("a shared REQUIRED header is still a breaking addition", () => {
    const before = { paths: { "/things": { get: { responses: {} } } } };
    const after = {
      paths: {
        "/things": {
          get: { responses: {}, parameters: [{ $ref: "#/components/parameters/Lang" }] },
        },
      },
      components: { parameters: { Lang: { ...header, required: true } } },
    };
    expect(rules(before, after, "breaking")).toEqual(["request-parameter-added-required"]);
  });
});
