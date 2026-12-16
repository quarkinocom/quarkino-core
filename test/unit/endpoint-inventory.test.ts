import { describe, expect, it } from "vitest";
import {
  applicableClasses,
  authOf,
  deriveCells,
  extractEndpoints,
  parseScenarioDoc,
  perfFileNameFor,
  permissionOf,
  renderGraphYaml,
  renderInventoryMarkdown,
  renderMermaid,
  renderOpenApi,
  renderScenarioScaffold,
  scenarioFileNameFor,
  ScenarioDocError,
  tierOf,
  validateArtifacts,
  type Artifacts,
  type EndpointRow,
  type OpenApiSpec,
} from "../../scripts/endpoint-inventory/lib.js";

/**
 * The endpoint inventory is a pure function of the OpenAPI document and the
 * per-endpoint artifacts (M30 T30.3). These cover that function directly —
 * particularly the failure paths, because a generator that silently skips a
 * malformed document would report finished work as un-started and send someone
 * to redo it.
 */
const spec: OpenApiSpec = {
  paths: {
    "/health": { get: { tags: ["health"] } },
    "/admin/things": {
      get: { tags: ["admin-things"], security: [{ cookieAuth: [] }] },
      post: { tags: ["admin-things"], security: [{ cookieAuth: [] }] },
    },
    "/things/{slug}": { get: { tags: ["content"] } },
  },
};

const emptyArtifacts = (): Artifacts => ({
  docs: new Map(),
  testFiles: new Set(),
  perf: new Map(),
});

const doc = (markdown: string) => parseScenarioDoc(markdown, "stub.md");

/**
 * The first row the fixture spec yields, asserted rather than assumed.
 *
 * `extractEndpoints(spec)[0]` is `EndpointRow | undefined`. Reading straight
 * through it would fail three lines later with a TypeError about a property,
 * naming neither the fixture nor the reason; this names both.
 */
function firstEndpoint(): EndpointRow {
  const [row] = extractEndpoints(spec);
  if (!row) throw new Error("the fixture spec produced no endpoints — check `spec` above");
  return row;
}

describe("extractEndpoints", () => {
  const rows = extractEndpoints(spec);

  it("derives id, area, auth and tier from the document", () => {
    expect(rows.map((r) => r.id)).toEqual([
      "GET /health",
      "GET /things/{slug}",
      "GET /admin/things",
      "POST /admin/things",
    ]);
  });

  it("sorts infra first and back-office last", () => {
    expect(rows.map((r) => r.tier)).toEqual([0, 1, 4, 4]);
  });

  it("classifies auth from the security requirement and the path", () => {
    expect(authOf({}, "/things")).toBe("public");
    expect(authOf({ security: [{}] }, "/admin/x")).toBe("admin");
    expect(authOf({ security: [{}] }, "/me/x")).toBe("user");
    expect(authOf({}, "/webhooks/stripe")).toBe("machine");
  });

  it("puts webhooks in the machine tier and health in infra", () => {
    expect(tierOf("webhooks", "/webhooks/stripe")).toBe(3);
    expect(tierOf("health", "/health")).toBe(0);
    expect(tierOf("content", "/content/x")).toBe(1);
    expect(tierOf("orders", "/orders")).toBe(2);
  });
});

describe("parseScenarioDoc", () => {
  it("reads front-matter and counts the scenario table", () => {
    const parsed = doc(`---
id: GET /auth/me
auth: user
test: test/endpoint/auth/me.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: [OTP_PEPPER]
---
# GET /auth/me

| #   | Given / When | Then | Class |
| --- | ------------ | ---- | ----- |
| S1  | no cookie    | 401  | unauth |
| S2  | valid        | 200  | happy |
`);
    expect(parsed.frontMatter.id).toBe("GET /auth/me");
    expect(parsed.frontMatter.dependsOn).toEqual(["POST /auth/otp/verify"]);
    expect(parsed.frontMatter.settings).toEqual(["OTP_PEPPER"]);
    expect(parsed.scenarioCount).toBe(2);
    expect(parsed.hasRoundTrip).toBe(false);
  });

  it("notices a round-trip scenario", () => {
    expect(
      doc(`---
id: POST /x
---
| #  | Given | Then | Class |
| -- | ----- | ---- | ----- |
| S1 | write | row persisted | round-trip |
`).hasRoundTrip,
    ).toBe(true);
  });

  it("names the file when front-matter is missing, malformed or has no id", () => {
    expect(() => parseScenarioDoc("# no front matter", "a.md")).toThrow(ScenarioDocError);
    expect(() => parseScenarioDoc("# no front matter", "a.md")).toThrow(/a\.md/);
    expect(() => parseScenarioDoc("---\nid: [1,2\n---\n", "b.md")).toThrow(/b\.md/);
    expect(() => parseScenarioDoc("---\nauth: user\n---\n", "c.md")).toThrow(/needs an `id`/);
    expect(() => parseScenarioDoc("---\nid: GET /x\ndependsOn: nope\n---\n", "d.md")).toThrow(
      /`dependsOn` must be a list/,
    );
  });

  it("treats a document with no table as zero scenarios rather than failing", () => {
    expect(doc("---\nid: GET /x\n---\n# notes only\n").scenarioCount).toBe(0);
  });
});

describe("deriveCells", () => {
  const row: EndpointRow = {
    id: "POST /admin/things",
    method: "POST",
    path: "/admin/things",
    area: "admin-things",
    auth: "admin",
    featureFlag: "?",
    rateLimitTier: "authenticated-read",
    tier: 4,
  };

  it("shows an un-worked endpoint as entirely unticked", () => {
    const cells = deriveCells(row, emptyArtifacts());
    expect(cells.status).toBe("☐ scen · ☐ tests · ☐ green · ☐ rt");
    expect(cells.scenarios).toBe("");
    expect(cells.test).toBe("");
  });

  it("ticks scenarios and tests only when the declared test file exists", () => {
    const artifacts = emptyArtifacts();
    artifacts.docs.set(
      row.id,
      doc(`---
id: POST /admin/things
test: test/endpoint/admin/things.test.ts
---
| # | Given | Then | Class |
| - | ----- | ---- | ----- |
| S1 | a | b | round-trip |
`),
    );
    expect(deriveCells(row, artifacts).status).toBe("☑ scen · ☐ tests · ☐ green · ☑ rt");

    artifacts.testFiles.add("test/endpoint/admin/things.test.ts");
    expect(deriveCells(row, artifacts).status).toBe("☑ scen · ☑ tests · ☑ green · ☑ rt");
  });

  it("marks round-trip as not applicable for a read", () => {
    const read: EndpointRow = { ...row, id: "GET /admin/things", method: "GET" };
    expect(deriveCells(read, emptyArtifacts()).status).toContain("— rt");
  });

  it("renders the not-benchable reason, and a record over it (#1134)", () => {
    const artifacts = emptyArtifacts();
    artifacts.docs.set(
      row.id,
      doc("---\nid: POST /admin/things\nperf:\n  notBenchable: one-time\n---\n"),
    );
    expect(deriveCells(row, artifacts).perf).toBe("⏳ one-time");

    // The measurement is the newer fact. The coverage rule refuses the two
    // together; until it is fixed, the inventory shows what was measured.
    artifacts.perf.set(row.id, { p95: 12, target: { good: 100 }, verdict: "pass", great: true });
    expect(deriveCells(row, artifacts)).toMatchObject({
      p95: "12ms",
      target: "≤100ms",
      perf: "✅ great",
    });
  });

  it("prints the issue that owns a miss, and nothing beside a pass (#1134)", () => {
    const artifacts = emptyArtifacts();
    const owners = { [row.id]: "#1" };
    artifacts.perf.set(row.id, { p95: 578, target: { good: 50 }, verdict: "fail" });
    expect(deriveCells(row, artifacts, owners).perf).toBe("❌ fail · #1");

    artifacts.perf.set(row.id, { p95: 20, target: { good: 50 }, verdict: "pass" });
    expect(deriveCells(row, artifacts, owners).perf).toBe("✅ pass");
  });

  it("lets the document override auth and feature", () => {
    const artifacts = emptyArtifacts();
    artifacts.docs.set(
      row.id,
      doc("---\nid: POST /admin/things\nauth: developer\nfeature: wallet\n---\n"),
    );
    expect(deriveCells(row, artifacts)).toMatchObject({ auth: "developer", feature: "wallet" });
  });
});

describe("validateArtifacts", () => {
  const rows = extractEndpoints(spec);

  it("passes when everything lines up", () => {
    expect(validateArtifacts(rows, emptyArtifacts())).toEqual([]);
  });

  it("rejects a document for an endpoint that does not exist", () => {
    const artifacts = emptyArtifacts();
    artifacts.docs.set("GET /gone", doc("---\nid: GET /gone\n---\n"));
    expect(validateArtifacts(rows, artifacts).join()).toContain("not an endpoint");
  });

  it("rejects a declared test file that is missing", () => {
    const artifacts = emptyArtifacts();
    artifacts.docs.set(
      "GET /health",
      doc("---\nid: GET /health\ntest: test/endpoint/nope.test.ts\n---\n"),
    );
    expect(validateArtifacts(rows, artifacts).join()).toContain("does not exist");
  });

  it("rejects a dependsOn naming an unknown endpoint", () => {
    const artifacts = emptyArtifacts();
    artifacts.docs.set(
      "GET /health",
      doc("---\nid: GET /health\ndependsOn: [GET /imaginary]\n---\n"),
    );
    expect(validateArtifacts(rows, artifacts).join()).toContain("dependsOn");
  });

  it("rejects a perf record with no matching endpoint", () => {
    const artifacts = emptyArtifacts();
    artifacts.perf.set("GET /vanished", { p95: 1 });
    expect(validateArtifacts(rows, artifacts).join()).toContain("perf record");
  });
});

describe("rendering", () => {
  const rows = extractEndpoints(spec);

  it("is idempotent — the same inputs render byte-identical output", () => {
    const artifacts = emptyArtifacts();
    expect(renderInventoryMarkdown(rows, artifacts)).toBe(renderInventoryMarkdown(rows, artifacts));
    expect(renderGraphYaml(rows, artifacts)).toBe(renderGraphYaml(rows, artifacts));
  });

  it("states that the matrix is generated, so nobody edits it by hand", () => {
    expect(renderInventoryMarkdown(rows, emptyArtifacts())).toContain("Do not hand-edit");
  });

  it("carries dependsOn from the document into the graph and the diagram", () => {
    const artifacts = emptyArtifacts();
    artifacts.docs.set(
      "POST /admin/things",
      doc("---\nid: POST /admin/things\ndependsOn: [GET /admin/things]\n---\n"),
    );
    expect(renderGraphYaml(rows, artifacts)).toContain("GET /admin/things");
    expect(renderMermaid(rows, artifacts)).toMatch(/n\d+ --> n\d+/);
  });

  it("does not draw an edge for a dependency that is not in the graph", () => {
    const artifacts = emptyArtifacts();
    artifacts.docs.set(
      "GET /health",
      doc("---\nid: GET /health\ndependsOn: [GET /nowhere]\n---\n"),
    );
    expect(renderMermaid(rows, artifacts)).not.toMatch(/-->/);
  });
});

describe("scaffolding", () => {
  it("derives stable file names from the endpoint id", () => {
    expect(perfFileNameFor("GET /auth/me")).toBe("GET_auth_me");
    expect(scenarioFileNameFor("POST /content/{typeKey}/x")).toBe("POST_content_typeKey_x.md");
  });

  it("chooses the mandatory classes from the endpoint's shape", () => {
    const write = applicableClasses({
      id: "POST /admin/things",
      method: "POST",
      path: "/admin/things",
      area: "a",
      auth: "admin",
      featureFlag: "?",
      rateLimitTier: "authenticated-read",
      tier: 4,
    });
    expect(write).toEqual(
      expect.arrayContaining([
        "happy",
        "validation",
        "round-trip",
        "unauth",
        "forbidden",
        "conflict",
      ]),
    );

    const publicList = applicableClasses({
      id: "GET /things",
      method: "GET",
      path: "/things",
      area: "content",
      auth: "public",
      featureFlag: "?",
      rateLimitTier: "authenticated-read",
      tier: 1,
    });
    expect(publicList).toContain("list");
    expect(publicList).not.toContain("unauth");
  });

  it("scaffolds a document the generator can parse back", () => {
    const row = firstEndpoint();
    const parsed = parseScenarioDoc(renderScenarioScaffold(row), "scaffold.md");
    expect(parsed.frontMatter.id).toBe(row.id);
  });

  it("counts an EMPTY scaffold as zero scenarios, so scaffolding cannot fake progress", () => {
    // Scaffolded rows are `| S1 | | | happy |` — a class list, not scenarios.
    // Counting them would have ticked "☑ scen" on all 404 endpoints the moment
    // the scaffolder ran, reporting the milestone finished on the day it began.
    const row = firstEndpoint();
    const scaffold = renderScenarioScaffold(row);
    expect(parseScenarioDoc(scaffold, "s.md").scenarioCount).toBe(0);

    const artifacts = emptyArtifacts();
    artifacts.docs.set(row.id, parseScenarioDoc(scaffold, "s.md"));
    expect(deriveCells(row, artifacts).status).toContain("☐ scen");
  });

  it("counts a row once both its behaviour cells are filled in", () => {
    const filled = parseScenarioDoc(
      `---
id: GET /health
---
| #  | Given / When | Then | Class |
| -- | ------------ | ---- | ----- |
| S1 | a request    | 200  | happy |
| S2 |              |      | unauth |
`,
      "f.md",
    );
    expect(filled.scenarioCount).toBe(1);
  });
});

describe("the Permission column (#538)", () => {
  const spec: OpenApiSpec = {
    paths: {
      "/admin/orders/{id}/refund": {
        post: {
          tags: ["admin-orders"],
          security: [{ cookieAuth: [] }],
          "x-permission": "orders.process",
        } as never,
      },
      // A route that still uses the coarse capability gate — no `x-permission`.
      "/admin/dashboard/": {
        get: { tags: ["admin-dashboard"], security: [{ cookieAuth: [] }] } as never,
      },
      "/content/{key}": { get: { tags: ["content"] } as never },
    },
  };

  it("reads the permission the route declares, and nothing else", () => {
    const rows = extractEndpoints(spec);
    const byId = new Map(rows.map((r) => [r.id, r]));
    // The inventory is the QA matrix: an Auth column saying only "admin"
    // produces a test that grants the wrong thing and passes for the wrong
    // reason.
    expect(byId.get("POST /admin/orders/{id}/refund")?.permission).toBe("orders.process");
    // Empty is ACCURATE, not blank — it says this route declares none, which is
    // the remaining migration surface from #136 rather than a gap to fill by hand.
    expect(byId.get("GET /admin/dashboard/")?.permission).toBe("");
    expect(byId.get("GET /content/{key}")?.permission).toBe("");
  });

  it("keeps Auth as the TIER, so nothing that reads it changes (AC3)", () => {
    const rows = extractEndpoints(spec);
    const byId = new Map(rows.map((r) => [r.id, r]));
    // Auth answers "how far in must a caller be" — public/user/admin/machine —
    // and the scenario front-matter overrides and `unauth`/`forbidden` classes
    // are keyed on it. Permission answers a different question, so it is a
    // different column.
    expect(byId.get("POST /admin/orders/{id}/refund")?.auth).toBe("admin");
    expect(byId.get("GET /content/{key}")?.auth).toBe("public");
  });

  it("renders it, so a stale committed copy fails the check (AC2)", () => {
    const artifacts: Artifacts = { docs: new Map(), perf: new Map(), testFiles: new Set() };
    const markdown = renderInventoryMarkdown(extractEndpoints(spec), artifacts);
    expect(markdown).toContain("| Permission |");
    expect(markdown).toContain("orders.process");
    // Derived from the live app's OpenAPI, so changing a route's permission
    // without regenerating leaves the committed file different from the
    // rendered one — which is exactly what `gen:inventory:check` compares.
    expect(permissionOf({ "x-permission": "roles.permit" } as never)).toBe("roles.permit");
    expect(permissionOf({} as never)).toBe("");
  });
});

/**
 * The spec as a committed artefact (M49 T49.6).
 *
 * Determinism is the whole requirement, and it matters more than it looks:
 * T49.7's gate diffs this file against `main`'s, so a document whose key order
 * depended on the order Fastify happened to register routes would report a
 * breaking change on every merge request until somebody stopped believing it.
 */
describe("renderOpenApi", () => {
  const live = {
    openapi: "3.0.3",
    servers: [
      { url: "https://stage-api.example.com", description: "This environment" },
      { url: "http://localhost:4000", description: "Local development" },
    ],
    paths: { "/health": { get: { tags: ["health"] } } },
  };

  it("AC1 — is byte-identical for two documents that differ only in key order", () => {
    // The real generator renders the same object twice, which any
    // implementation passes. The property that actually protects the gate is
    // this one: the same CONTENT reached in a different insertion order must
    // produce the same bytes, because that is what differs between two boots.
    const reordered = {
      paths: { "/health": { get: { tags: ["health"] } } },
      servers: live.servers,
      openapi: "3.0.3",
    };
    expect(renderOpenApi(reordered)).toBe(renderOpenApi(live));
    expect(renderOpenApi(live).endsWith("\n")).toBe(true);
  });

  it("keeps ARRAY order, which is content rather than presentation", () => {
    // A sorted `required` list or a reordered `enum` is a different document,
    // and for `parameters` a different one to a reader too. Sorting keys is
    // tidying; sorting arrays would be lying.
    const rendered = renderOpenApi({
      ...live,
      components: { schemas: { Thing: { required: ["b", "a"], enum: ["z", "y"] } } },
    });
    const parsed = JSON.parse(rendered) as {
      components: { schemas: { Thing: { required: string[]; enum: string[] } } };
    };
    expect(parsed.components.schemas.Thing.required).toEqual(["b", "a"]);
    expect(parsed.components.schemas.Thing.enum).toEqual(["z", "y"]);
  });

  it("🔒 AC3 — replaces the servers block, so no environment reaches the artefact", () => {
    // `swagger.plugin.ts` puts `PUBLIC_APP_URL` in the first entry: a
    // developer's `.env` on one machine, a CI placeholder on another. Committed
    // verbatim it would produce a diff that depends on whose machine ran the
    // generator.
    const rendered = renderOpenApi(live);
    expect(rendered).not.toContain("stage-api.example.com");
    const parsed = JSON.parse(rendered) as { servers: { url: string }[] };
    expect(parsed.servers).toHaveLength(1);
    expect(parsed.servers[0]!.url).toBe("{baseUrl}");
  });

  it("AC4 — a new endpoint changes the document", () => {
    // Which is what makes `--check` fail until the regenerated spec is
    // committed; the check itself is the same machinery the other three
    // artefacts already go through.
    const withOneMore = {
      ...live,
      paths: { ...live.paths, "/things": { get: { tags: ["content"] } } },
    };
    expect(renderOpenApi(withOneMore)).not.toBe(renderOpenApi(live));
    expect(renderOpenApi(withOneMore)).toContain('"/things"');
  });
});
