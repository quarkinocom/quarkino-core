import { describe, expect, it } from "vitest";
import {
  areaDirName,
  authHeaderFor,
  exampleFor,
  renderCollection,
  renderRequest,
  requestFileName,
} from "../../scripts/endpoint-inventory/collection.js";
import type { EndpointRow, OpenApiSpec } from "../../scripts/endpoint-inventory/lib.js";

/**
 * The collection generator (#25, M49 T49.10).
 *
 * The tree itself is 704 generated files nobody reads by hand, which is exactly
 * why the RULES that produce it need reading. These are the ones that would be
 * silently wrong: the auth header per actor kind, path parameters as variables
 * rather than as somebody's local ids, the grouping, and determinism.
 */
const row = (over: Partial<EndpointRow> & { id: string }): EndpointRow => ({
  method: over.id.split(" ")[0] ?? "GET",
  path: over.id.split(" ")[1] ?? "/",
  area: "cart",
  auth: "public",
  featureFlag: "?",
  tier: 1,
  rateLimitTier: "public-unauthenticated",
  ...over,
});

describe("the auth header comes from the actor kind (#25 AC5)", () => {
  it("gives each kind its own, and public none", () => {
    expect(authHeaderFor("public")).toBeUndefined();
    expect(authHeaderFor("user")).toEqual({ name: "Cookie", value: "access_token={{userToken}}" });
    expect(authHeaderFor("admin")).toEqual({
      name: "Cookie",
      value: "access_token={{adminToken}}",
    });
    expect(authHeaderFor("machine")?.value).toBe("{{webhookSignature}}");
  });

  it("🔒 never emits a literal token, whatever the kind", () => {
    // The header is the one place a working token would be most useful and most
    // damaging. Every kind must produce a variable, or nothing.
    for (const kind of ["public", "user", "admin", "machine", "something-new"]) {
      const header = authHeaderFor(kind);
      if (header) expect(header.value, kind).toMatch(/\{\{\w+\}\}/);
    }
  });
});

describe("path parameters (#25 AC4)", () => {
  it("prefers the spec's example, then the schema's, then an enum, then a default", () => {
    expect(exampleFor({ name: "slug", example: "a-slug" })).toBe("a-slug");
    expect(exampleFor({ name: "slug", schema: { example: "from-schema" } })).toBe("from-schema");
    expect(exampleFor({ name: "state", schema: { enum: ["draft", "live"] } })).toBe("draft");
    expect(exampleFor({ name: "page", schema: { default: 2 } })).toBe("2");
  });

  it("🔒 falls back to a question, never to a plausible id", () => {
    // An id somebody typed here is an id that existed on their machine, and it
    // rots the moment the database is reseeded — while still looking correct.
    expect(exampleFor({ name: "id" })).toBe("replace-me-id");
    expect(exampleFor({ name: "count", schema: { type: "integer" } })).toBe("1");
  });

  it("renders them as Bruno path variables, not as literals in the url", () => {
    const bru = renderRequest(
      row({ id: "GET /admin/users/{id}", auth: "admin", area: "admin-users" }),
      { summary: "Get a user", parameters: [{ name: "id", in: "path" }] } as never,
      3,
    );
    expect(bru).toContain("url: {{baseUrl}}/admin/users/:id");
    expect(bru).toContain("params:path {");
    expect(bru).toContain("  id: replace-me-id");
    expect(bru).toContain("  Cookie: access_token={{adminToken}}");
  });

  it("gives a body block only to the methods that carry one", () => {
    const get = renderRequest(row({ id: "GET /cart/" }), { summary: "Cart" } as never, 1);
    const post = renderRequest(row({ id: "POST /cart/lines" }), { summary: "Add" } as never, 1);
    expect(get).toContain("body: none");
    expect(get).not.toContain("body:json");
    expect(post).toContain("body: json");
    expect(post).toContain("body:json {");
  });

  it("keeps a multi-line summary on one line", () => {
    // Bruno's format escapes nothing, so a newline in a value ends the field and
    // the rest of the summary becomes a syntax error in a file nobody opens.
    const bru = renderRequest(
      row({ id: "GET /x" }),
      { summary: "First line\n  and a second" } as never,
      1,
    );
    expect(bru).toContain("  name: First line and a second");
  });
});

describe("the tree (#25 AC7, AC8)", () => {
  const spec = {
    paths: {
      "/cart/": { get: { summary: "Cart", tags: ["cart"] } },
      "/admin/users/{id}": { get: { summary: "User", tags: ["admin-users"] } },
    },
  } as unknown as OpenApiSpec;
  const rows = [
    row({ id: "GET /cart/", area: "cart" }),
    row({ id: "GET /admin/users/{id}", area: "admin-users", auth: "admin" }),
  ];

  it("groups by the manifest's areas", () => {
    const files = renderCollection(rows, spec);
    expect([...files.keys()]).toContain("cart/folder.bru");
    expect([...files.keys()]).toContain("admin-users/folder.bru");
    expect([...files.keys()]).toContain("bruno.json");
    expect([...files.keys()]).toContain("environments/local.bru");
  });

  it("🔒 AC8 — two generations are byte-identical", () => {
    // Not a nicety: a tree that reorders itself makes `--check` fail at random,
    // and the check gets removed by somebody who is right to be annoyed.
    const first = [...renderCollection(rows, spec)].map(([k, v]) => `${k} ${v}`);
    const second = [...renderCollection([...rows].reverse(), spec)].map(([k, v]) => `${k} ${v}`);
    expect(second.sort()).toEqual(first.sort());
  });

  it("turns an area into a directory name safely", () => {
    expect(areaDirName("admin-users")).toBe("admin-users");
    expect(areaDirName("Admin Users")).toBe("admin-users");
    expect(areaDirName("—")).toBe("other");
  });

  it("gives two similarly-named endpoints different file names", () => {
    const a = requestFileName(row({ id: "GET /a/b" }), 1);
    const b = requestFileName(row({ id: "GET /a-b" }), 2);
    expect(a).not.toBe(b);
    expect(a.endsWith(".bru")).toBe(true);
  });
});
