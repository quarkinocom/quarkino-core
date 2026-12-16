import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

vi.mock("../../../src/lib/queue/queues.js", () => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");

/**
 * Every operation has a stable, hand-chosen `operationId` (#1132).
 *
 * 🔴 None of the 763 operations had one. A generator then names each client
 * function after its URL: orval turned `GET /` into `useGet`, and
 * `GET /admin/cases/{id}/documents/{docId}/download` into
 * `useGetAdminCasesIdDocumentsDocIdDownload`. Those names change whenever a
 * path segment is renamed. The panel's data layer is generated from this
 * document (#13), so a URL tidy-up would have become a rename across the panel.
 *
 * Each name was proposed from method + path + summary, reviewed by hand, and
 * placed in its route's `schema`. It lives beside the route, not in a table
 * keyed by URL, so a renamed path keeps its name. `spec:diff` treats a changed
 * `operationId` as breaking. The convention is `docs/api-contract-standards.md`
 * rule 4.
 *
 * The corpus is the document the app builds, so a route added tomorrow is
 * checked without being listed anywhere. A hidden route is not in the document
 * and needs no name.
 */

type Spec = { paths: Record<string, Record<string, { operationId?: unknown }>> };

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];

/** `verbNoun…`: lower-case first word, then capitalised words. `logout` is one word and refused. */
const CAMEL_CASE = /^[a-z]+(?:[A-Z][a-z0-9]*)+$/;

/**
 * The CRUD verbs, and the one method each may name. A domain verb (`publish`,
 * `refund`, `reorder`…) is free: the rule is only that a name claiming a CRUD
 * meaning has the method that carries it.
 */
const CRUD_METHOD: Readonly<Record<string, string>> = {
  list: "GET",
  get: "GET",
  create: "POST",
  update: "PATCH",
  replace: "PUT",
  delete: "DELETE",
};

export interface OperationIdFindings {
  operations: number;
  missing: string[];
  duplicated: string[];
  notCamelCase: string[];
  wrongMethod: string[];
}

export function operationIdFindings(spec: Spec): OperationIdFindings {
  const seen = new Map<string, string[]>();
  const findings: OperationIdFindings = {
    operations: 0,
    missing: [],
    duplicated: [],
    notCamelCase: [],
    wrongMethod: [],
  };
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (!METHODS.includes(method)) continue;
      findings.operations += 1;
      const where = `${method.toUpperCase()} ${path}`;
      const id = operation.operationId;
      if (typeof id !== "string" || id.length === 0) {
        findings.missing.push(where);
        continue;
      }
      seen.set(id, [...(seen.get(id) ?? []), where]);
      if (!CAMEL_CASE.test(id)) findings.notCamelCase.push(`${where} → ${id}`);
      const verb = /^[a-z]+/.exec(id)?.[0] ?? "";
      const expected = CRUD_METHOD[verb];
      if (expected !== undefined && expected !== method.toUpperCase()) {
        findings.wrongMethod.push(`${where} → ${id} (\`${verb}\` is ${expected})`);
      }
    }
  }
  for (const [id, where] of seen) {
    if (where.length > 1) findings.duplicated.push(`${id}: ${where.join(", ")}`);
  }
  return findings;
}

describe("every operation has an operationId (#1132)", () => {
  let app: FastifyInstance;
  let findings: OperationIdFindings;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    findings = operationIdFindings(app.swagger() as unknown as Spec);
  });
  afterAll(async () => app.close());

  it("reads the whole document, not an empty one", () => {
    // 763 when this was written. A floor, not a pin: routes are added weekly.
    expect(findings.operations).toBeGreaterThan(700);
  });

  it("names every operation", () => {
    expect(findings.missing).toEqual([]);
  });

  it("names no two operations alike", () => {
    expect(findings.duplicated).toEqual([]);
  });

  it("spells every name in camelCase, verb first", () => {
    expect(findings.notCamelCase).toEqual([]);
  });

  it("gives a CRUD verb only to the method that carries it", () => {
    expect(findings.wrongMethod).toEqual([]);
  });
});

describe("the rule can fail", () => {
  const doc = (paths: Spec["paths"]): Spec => ({ paths });

  it("reports an operation with no name, and one with an empty name", () => {
    const found = operationIdFindings(
      doc({ "/a": { get: {} }, "/b": { get: { operationId: "" } } }),
    );
    expect(found.missing).toEqual(["GET /a", "GET /b"]);
  });

  it("reports a name used twice, with both operations", () => {
    const found = operationIdFindings(
      doc({
        "/a": { get: { operationId: "getThing" } },
        "/b": { get: { operationId: "getThing" } },
      }),
    );
    expect(found.duplicated).toEqual(["getThing: GET /a, GET /b"]);
  });

  it("reports a name that is not camelCase, including a one-word name", () => {
    const found = operationIdFindings(
      doc({
        "/a": { get: { operationId: "get_thing" } },
        "/b": { get: { operationId: "GetThing" } },
        "/c": { post: { operationId: "logout" } },
      }),
    );
    expect(found.notCamelCase).toHaveLength(3);
  });

  it("reports a CRUD verb on the wrong method, and leaves a domain verb alone", () => {
    const found = operationIdFindings(
      doc({
        "/a": { post: { operationId: "getOptions" } },
        "/b": { put: { operationId: "updateRules" } },
        "/c": { post: { operationId: "publishEntry" } },
      }),
    );
    expect(found.wrongMethod).toEqual([
      "POST /a → getOptions (`get` is GET)",
      "PUT /b → updateRules (`update` is PATCH)",
    ]);
  });

  it("ignores a path item's non-operation keys", () => {
    const found = operationIdFindings(doc({ "/a": { parameters: {} as never } }));
    expect(found.operations).toBe(0);
  });
});
