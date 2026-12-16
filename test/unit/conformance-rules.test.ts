import { describe, expect, it } from "vitest";
import {
  fillPath,
  isAllowlisted,
  isMachineAuthenticated,
  isProtected,
  isRegisteredCode,
  listOperations,
  placeholderFor,
  readEnvelope,
  referenceCorpus,
  specDanglingReferenceFindings,
  specEmptyPatchFindings,
  refusesEmptyObject,
  specHollowResponseFindings,
  specOpenResponseFindings,
  openResponseCorpus,
  requiredQuery,
  staleAllowlistEntries,
  validateAllowlist,
  type AllowlistEntry,
  type SweptSpec,
} from "../endpoint/_conformance/rules.js";
import { openResponse, openValue } from "../../src/models/common.schemas.js";

/**
 * The decision logic behind the conformance sweep (M30 T30.2). The sweep itself
 * proves the live API conforms; these prove the sweep would NOTICE if it did
 * not — a rule that cannot fail is not a rule.
 */
const spec: SweptSpec = {
  paths: {
    "/admin/things": {
      get: { security: [{ cookieAuth: [] }] },
      post: { security: [{ cookieAuth: [] }], requestBody: { required: true } },
    },
    "/things/{slug}": {
      get: {
        parameters: [{ in: "path", name: "slug", required: true, schema: { type: "string" } }],
      },
    },
  },
};

describe("listOperations", () => {
  it("finds every method on every path, in a stable order", () => {
    expect(listOperations(spec).map((o) => o.id)).toEqual([
      "GET /admin/things",
      "GET /things/{slug}",
      "POST /admin/things",
    ]);
  });

  it("ignores non-method keys such as parameters or summary", () => {
    const withNoise = { paths: { "/x": { get: {}, summary: {}, parameters: {} } } } as SweptSpec;
    expect(listOperations(withNoise).map((o) => o.id)).toEqual(["GET /x"]);
  });
});

describe("isProtected", () => {
  it("reads the document's security requirement", () => {
    expect(isProtected({ security: [{ cookieAuth: [] }] })).toBe(true);
    expect(isProtected({ security: [] })).toBe(false);
    expect(isProtected({})).toBe(false);
  });

  it("treats webhooks as machine-authenticated rather than unguarded", () => {
    expect(isMachineAuthenticated("/webhooks/stripe")).toBe(true);
    expect(isMachineAuthenticated("/admin/users")).toBe(false);
  });
});

describe("placeholderFor", () => {
  it("respects an enum, a numeric type and a boolean", () => {
    expect(placeholderFor({ in: "path", name: "s", schema: { enum: ["draft", "live"] } })).toBe(
      "draft",
    );
    expect(placeholderFor({ in: "path", name: "n", schema: { type: "integer" } })).toBe("1");
    expect(placeholderFor({ in: "query", name: "b", schema: { type: "boolean" } })).toBe("false");
  });

  it("honours a declared format, so validation cannot pre-empt the guard", () => {
    expect(placeholderFor({ in: "query", name: "d", schema: { format: "date-time" } })).toMatch(
      /^\d{4}-\d{2}-\d{2}T/,
    );
    expect(placeholderFor({ in: "query", name: "e", schema: { format: "email" } })).toContain("@");
    expect(placeholderFor({ in: "path", name: "u", schema: { format: "uuid" } })).toHaveLength(36);
  });

  it("honours length bounds — a 3-character currency code gets 3 characters", () => {
    expect(placeholderFor({ in: "path", name: "code", schema: { maxLength: 3 } })).toHaveLength(3);
    expect(placeholderFor({ in: "path", name: "long", schema: { minLength: 40 } })).toHaveLength(
      40,
    );
  });
});

describe("fillPath and requiredQuery", () => {
  it("substitutes every path parameter", () => {
    expect(fillPath("/a/{one}/b/{two}")).toBe("/a/zzconformancezz/b/zzconformancezz");
  });

  it("uses each parameter's own schema", () => {
    const filled = fillPath("/c/{code}/r/{page}", [
      { in: "path", name: "code", schema: { maxLength: 3 } },
      { in: "path", name: "page", schema: { type: "integer" } },
    ]);
    expect(filled).toBe("/c/zzc/r/1");
  });

  it("fills required query parameters only", () => {
    expect(
      requiredQuery([
        { in: "query", name: "from", required: true, schema: { format: "date" } },
        { in: "query", name: "page", schema: { type: "integer" } },
      ]),
    ).toEqual({ from: "2020-01-01" });
  });
});

describe("readEnvelope", () => {
  it("accepts the contract envelope", () => {
    const { envelope } = readEnvelope(
      JSON.stringify({ error: { code: "NOT_FOUND", message: "no" } }),
    );
    expect(envelope).toEqual({ code: "NOT_FOUND", message: "no", details: undefined });
  });

  it("explains a non-conforming body instead of just rejecting it", () => {
    // The exact shape Fastify's built-in not-found handler used to return.
    const { envelope, problem } = readEnvelope(
      JSON.stringify({ message: "Route GET:/x not found", error: "Not Found", statusCode: 404 }),
    );
    expect(envelope).toBeUndefined();
    expect(problem).toContain("message, error, statusCode");
  });

  it("reports unparseable and malformed bodies", () => {
    expect(readEnvelope("<html>nope</html>").problem).toContain("not JSON");
    expect(readEnvelope(JSON.stringify({ error: { message: "x" } })).problem).toContain(
      "`error.code`",
    );
    expect(readEnvelope(JSON.stringify({ error: { code: "X" } })).problem).toContain(
      "`error.message`",
    );
  });
});

describe("isRegisteredCode", () => {
  it("rejects an ad-hoc code that is not in the registry", () => {
    expect(isRegisteredCode("NOT_FOUND", ["NOT_FOUND"])).toBe(true);
    expect(isRegisteredCode("SOMETHING_MADE_UP", ["NOT_FOUND"])).toBe(false);
  });
});

describe("the allowlist ratchet", () => {
  // Named rather than indexed out of the array. `good[0]` is
  // `AllowlistEntry | undefined`, so every `{ ...good[0], … }` below produced an
  // object whose every field was optional — which is not what any of these
  // cases means, and is why they could not be type-checked.
  const byDesign: AllowlistEntry = {
    id: "POST /a",
    rule: "spec-security",
    kind: "by-design",
    reason: "sign-in cannot require a session",
  };
  const debt: AllowlistEntry = {
    id: "GET /b",
    rule: "unauth",
    kind: "debt",
    reason: "guard is missing, tracked",
    issue: "#42",
  };
  const good: AllowlistEntry[] = [byDesign, debt];

  it("accepts well-formed entries", () => {
    expect(validateAllowlist(good)).toEqual([]);
  });

  it("refuses debt without a tracked issue — otherwise it is just a silenced test", () => {
    const problems = validateAllowlist([{ ...debt, issue: undefined }]);
    expect(problems.join()).toContain("must reference a tracker issue");
  });

  it("does not demand an issue for a by-design entry", () => {
    expect(validateAllowlist([byDesign])).toEqual([]);
  });

  it("refuses a missing kind, a thin reason, and duplicates", () => {
    expect(validateAllowlist([{ ...byDesign, kind: "whatever" as "debt" }]).join()).toContain(
      "kind must be",
    );
    expect(validateAllowlist([{ ...byDesign, reason: "meh" }]).join()).toContain(
      "at least 10 characters",
    );
    expect(validateAllowlist([byDesign, byDesign]).join()).toContain("duplicate");
  });

  it("matches an exception only for its own rule", () => {
    expect(isAllowlisted(good, "GET /b", "unauth")).toBe(true);
    expect(isAllowlisted(good, "GET /b", "envelope")).toBe(false);
  });

  it("flags an entry whose endpoint no longer exists, so the ratchet cannot loosen", () => {
    expect(staleAllowlistEntries(good, ["POST /a"])).toEqual(["unauth::GET /b"]);
  });
});

describe("specHollowResponseFindings — documented, and documented as nothing (#897, #949)", () => {
  const json = (schema: unknown) => ({
    responses: { "200": { content: { "application/json": { schema } } } },
  });
  const findings = (op: unknown, components?: Record<string, unknown>) => {
    const spec = { paths: { "/x": { get: op } }, components: { schemas: components ?? {} } };
    return specHollowResponseFindings(
      listOperations(spec as unknown as SweptSpec),
      spec as unknown as SweptSpec,
    );
  };

  it("flags all three spellings of an object nothing can survive", () => {
    // 1. the bare object — #895's three DELETEs
    expect(findings(json({ type: "object" }))).toHaveLength(1);
    // 2. the same, wearing a union with null
    expect(findings(json({ type: ["object", "null"] }))).toHaveLength(1);
    // 3. 🔴 the union that declares EVERYTHING and serialises NOTHING (#949) —
    //    the spelling that reads as the most permissive of the three
    expect(
      findings(json({ type: ["object", "array", "string", "number", "boolean", "null"] })),
    ).toHaveLength(1);
  });

  it("does not flag a schema through which something CAN survive", () => {
    expect(findings(json({ type: "object", properties: { a: { type: "string" } } }))).toEqual([]);
    // `additionalProperties: true` passes everything. That is a different
    // question — #922's — with a different answer, and conflating the two would
    // make this rule demand the change that rule forbids.
    expect(findings(json({ type: "object", additionalProperties: true }))).toEqual([]);
    // An OPEN schema: no type at all, so no claim about objects. This is what
    // #949's four were changed TO, and the rule must not chase them back.
    expect(findings(json({}))).toEqual([]);
    // A scalar union that genuinely serialises.
    expect(findings(json({ type: ["string", "null"] }))).toEqual([]);
    // Composition describes the shape.
    expect(findings(json({ type: "object", oneOf: [{ type: "object" }] }))).toHaveLength(1);
  });

  it("descends — #897 measured the ROOT and two of #949's are properties", () => {
    const nested = json({
      type: "object",
      properties: {
        logs: {
          type: "array",
          items: {
            type: "object",
            properties: { metadata: { type: ["object", "array", "string"] } },
          },
        },
      },
    });
    const found = findings(nested);
    expect(found).toHaveLength(1);
    expect(found[0]!.detail).toContain("200.logs[].metadata");
  });

  it("resolves a $ref through components, and terminates on a recursive one", () => {
    const found = findings(json({ $ref: "#/components/schemas/Hollow" }), {
      Hollow: { type: "object" },
    });
    expect(found).toHaveLength(1);

    // A schema that refers to itself must not hang the sweep. The depth bound
    // is stated in the rule rather than discovered by a timeout.
    const recursive = findings(
      json({
        type: "object",
        properties: { child: { $ref: "#/components/schemas/Node" } },
      }),
      {
        Node: {
          type: "object",
          properties: { child: { $ref: "#/components/schemas/Node" }, bag: { type: "object" } },
        },
      },
    );
    expect(recursive.length).toBeGreaterThan(0);
  });

  it("ignores 204 and a non-JSON content type", () => {
    expect(
      specHollowResponseFindings(
        listOperations({
          paths: {
            "/x": {
              get: {
                responses: {
                  "204": { content: { "application/json": { schema: { type: "object" } } } },
                  "200": { content: { "text/csv": { schema: { type: "object" } } } },
                },
              },
            },
          },
        } as unknown as SweptSpec),
      ),
    ).toEqual([]);
  });
});

describe("specOpenResponseFindings — an unfiltered node says why, at any depth (#922, #1096)", () => {
  const json = (schema: unknown) => ({
    responses: { "200": { content: { "application/json": { schema } } } },
  });
  const run = (op: unknown, components?: Record<string, unknown>) => {
    const spec = { paths: { "/x": { get: op } }, components: { schemas: components ?? {} } };
    const swept = spec as unknown as SweptSpec;
    return specOpenResponseFindings(listOperations(swept), swept);
  };
  const where = (found: { detail: string }[]) => found.map((f) => f.detail.split(" ")[0]);
  const object = (properties: Record<string, unknown>) => ({ type: "object", properties });

  it("🔴 flags an open node with no reason ONE LEVEL DOWN — the population roots-only missed", () => {
    const found = run(
      json(
        object({
          order: object({ shipTo: { type: ["object", "null"], additionalProperties: true } }),
        }),
      ),
    );
    expect(where(found)).toEqual(["200.order.shipTo"]);
  });

  it("sees all four spellings of 'filters nothing': open object, untyped value, bare list, open map value", () => {
    const found = run(
      json(
        object({
          bag: { type: "object", additionalProperties: true },
          value: {},
          list: { type: "array" },
          map: { type: "object", additionalProperties: {} },
        }),
      ),
    );
    expect(where(found).sort()).toEqual(["200.bag", "200.list", "200.map{*}", "200.value"]);
  });

  it("accepts what the real helpers produce — so the marker the rule reads is the one they write", () => {
    expect(
      run(
        json(
          object({
            data: openResponse("authored"),
            seo: openResponse("authored", { nullable: true }),
            value: openValue("polymorphic"),
            map: { type: "object", additionalProperties: openValue("per key") },
            // Open WITH declared members: still open, still needs — and has — its reason.
            schema: { ...openResponse("a JSON Schema"), properties: { type: { type: "string" } } },
          }),
        ),
      ),
    ).toEqual([]);
  });

  it("flags the other direction: a reason on a node that is not open", () => {
    const stale = { ...openResponse("was open once"), additionalProperties: false };
    const found = run(json(object({ config: stale })));
    expect(where(found)).toEqual(["200.config"]);
    expect(found[0]!.detail).toContain("NOT open");
  });

  it("stops at an open node: what is under it is not filtered, and one reason covers it", () => {
    const found = run(
      json(object({ data: { ...openResponse("authored"), properties: { inner: {} } } })),
    );
    expect(found).toEqual([]);
  });

  it("does not call a map open — its keys are free, each value is filtered", () => {
    const map = { type: "object", additionalProperties: object({ n: { type: "integer" } }) };
    expect(run(json(object({ remaining: map })))).toEqual([]);
  });

  it("still sees an open ROOT, which is where #922 started", () => {
    expect(where(run(json({ type: "object", additionalProperties: true })))).toEqual(["200"]);
  });

  it("resolves a $ref, reports it per operation, and terminates on a recursive component", () => {
    const tree = {
      Node: object({
        children: { type: "array", items: { $ref: "#/components/schemas/Node" } },
        metadata: { type: "object", additionalProperties: true },
      }),
    };
    const found = run(
      json(object({ terms: { type: "array", items: { $ref: "#/components/schemas/Node" } } })),
      tree,
    );
    expect(where(found)).toEqual(["200.terms[].metadata"]);
  });

  it("ignores 204 and a file — a stream is never serialised, so there is nothing to filter", () => {
    const op = {
      responses: {
        "204": { content: { "application/json": { schema: {} } } },
        "200": { content: { "application/pdf": { schema: { type: "string", format: "binary" } } } },
      },
    };
    expect(run(op)).toEqual([]);
  });

  it("counts what it walked, so a walk that stops descending shows up as a smaller corpus", () => {
    const spec = {
      paths: {
        "/x": {
          get: json(object({ a: { type: "string" }, b: openValue("x"), c: object({ d: {} }) })),
        },
      },
    } as unknown as SweptSpec;
    // root, a, b, c, d — five nodes; b and d are open; one root.
    expect(openResponseCorpus(listOperations(spec), spec)).toEqual({ nodes: 5, open: 2, roots: 1 });
  });
});

describe("specDanglingReferenceFindings — every reference names something in the document (#1109)", () => {
  const withRefs = (body: unknown, schemas: Record<string, unknown>): SweptSpec => ({
    paths: {
      "/admin/fields": {
        post: {
          requestBody: { content: { "application/json": { schema: body } } },
          responses: { "400": { $ref: "#/components/schemas/ErrorResponse" } },
        },
      },
    },
    components: { schemas: { ErrorResponse: { type: "object" }, ...schemas } },
  });

  it("finds nothing when every reference resolves, including a component's reference to itself", () => {
    const spec = withRefs(
      { $ref: "#/components/schemas/computation" },
      {
        computation: {
          type: "object",
          properties: { args: { items: { $ref: "#/components/schemas/computation" } } },
        },
      },
    );
    expect(specDanglingReferenceFindings(spec)).toEqual([]);
    expect(referenceCorpus(spec)).toBe(3);
  });

  it("reports the reference the generator rewrote and never emitted — the #1109 shape", () => {
    const spec = withRefs(
      { type: "object", properties: { computed: { $ref: "#/components/schemas/computation" } } },
      {},
    );
    expect(specDanglingReferenceFindings(spec)).toEqual([
      expect.objectContaining({ id: "POST /admin/fields", rule: "spec-dangling-ref" }),
    ]);
  });

  it("reports a dangling reference inside a COMPONENT, not only inside an operation", () => {
    const spec = withRefs(
      { $ref: "#/components/schemas/outer" },
      {
        outer: { properties: { inner: { $ref: "#/components/schemas/missing" } } },
      },
    );
    expect(specDanglingReferenceFindings(spec).map((f) => f.id)).toEqual([
      "components.schemas.outer",
    ]);
  });

  it("reports a reference to anything outside the document, which a published contract never has", () => {
    for (const ref of ["computation", "computation#", "https://example.com/schema.json"]) {
      const spec = withRefs({ $ref: ref }, {});
      expect(specDanglingReferenceFindings(spec), ref).toHaveLength(1);
    }
  });

  it("reads the pointer as RFC 6901 does, and does not mistake an inherited key for a target", () => {
    const escaped = withRefs({ $ref: "#/components/schemas/a~1b" }, { "a/b": { type: "string" } });
    expect(specDanglingReferenceFindings(escaped)).toEqual([]);
    const inherited = withRefs({ $ref: "#/components/schemas/constructor" }, {});
    expect(specDanglingReferenceFindings(inherited)).toHaveLength(1);
  });

  it("reports one operation's same dangling reference once", () => {
    const twice = withRefs(
      { anyOf: [{ $ref: "#/components/schemas/gone" }, { $ref: "#/components/schemas/gone" }] },
      {},
    );
    expect(specDanglingReferenceFindings(twice)).toHaveLength(1);
  });
});

describe("specEmptyPatchFindings — a PATCH names at least one field (#1058)", () => {
  const props = { a: { type: "string" }, b: { type: "boolean" } };

  it("knows every spelling that refuses `{}`, and the one that does not", () => {
    expect(refusesEmptyObject({ type: "object", properties: props })).toBe(false);
    expect(refusesEmptyObject({ type: "object", properties: props, minProperties: 0 })).toBe(false);
    expect(refusesEmptyObject({ type: "object", properties: props, minProperties: 1 })).toBe(true);
    expect(refusesEmptyObject({ type: "object", properties: props, required: [] })).toBe(false);
    expect(refusesEmptyObject({ type: "object", properties: props, required: ["a"] })).toBe(true);
    // `anyOf` refuses only when EVERY branch does — one open branch admits `{}`.
    const branches = [{ required: ["a"] }, { required: ["b"] }];
    expect(refusesEmptyObject({ type: "object", anyOf: branches })).toBe(true);
    expect(refusesEmptyObject({ type: "object", anyOf: [...branches, {}] })).toBe(false);
    expect(refusesEmptyObject({ type: "object", oneOf: branches })).toBe(true);
    // `allOf` refuses when ANY member does.
    expect(refusesEmptyObject({ allOf: [{ type: "object" }, { minProperties: 1 }] })).toBe(true);
  });

  it("judges a body published as a component by what it names", () => {
    const spec = {
      paths: {},
      components: { schemas: { open: { type: "object" }, closed: { minProperties: 1 } } },
    };
    expect(refusesEmptyObject({ $ref: "#/components/schemas/open" }, spec)).toBe(false);
    expect(refusesEmptyObject({ $ref: "#/components/schemas/closed" }, spec)).toBe(true);
  });

  it("reports a PATCH that accepts `{}`, and nothing else", () => {
    const body = (schema: unknown) => ({
      requestBody: { content: { "application/json": { schema } } },
      responses: {},
    });
    const spec = {
      paths: {
        "/open": { patch: body({ type: "object", properties: props }) },
        "/closed": { patch: body({ type: "object", properties: props, minProperties: 1 }) },
        // Not a PATCH: a POST body with nothing required is a different question.
        "/post": { post: body({ type: "object", properties: props }) },
      },
    } as unknown as Parameters<typeof listOperations>[0];
    expect(specEmptyPatchFindings(listOperations(spec), spec).map((f) => f.id)).toEqual([
      "PATCH /open",
    ]);
  });
});
