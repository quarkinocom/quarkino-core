import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * What a generated client needs and used to find only in prose (#87):
 * `Accept-Language`, `X-Organization`, multipart bodies and `If-Match`.
 *
 * All of it is documentation. The document says what the server already does,
 * and these tests hold both halves: what the document declares, and that
 * declaring it changed nothing a request meets.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { allFeatures } = await import("../../src/services/features/registry.js");
const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");
const { asAdmin } = await import("../helpers/actors.js");
const { operationsOf } = await import("../../src/plugins/openapi-shared.js");

type Parameter = { $ref?: string; in?: string; name?: string; required?: boolean; schema?: object };
type Operation = {
  operationId?: string;
  parameters?: Parameter[];
  requestBody?: {
    required?: boolean;
    content: Record<string, { schema: { properties: Record<string, object>; required: string[] } }>;
  };
  "x-authorization"?: string;
  [key: string]: unknown;
};

let app: FastifyInstance;
let operations: { path: string; method: string; operation: Operation }[];

beforeAll(async () => {
  await resetDatabase();
  app = await buildApp({ modules: "all" });
  // A feature that is off answers 404 before any guard runs, so every one is on.
  await prisma.featureFlag.createMany({
    data: allFeatures().map((feature) => ({ key: feature.key, enabled: true })),
    skipDuplicates: true,
  });
  await bustFeatureStatesCache();
  await app.ready();
  operations = operationsOf(app.swagger() as never) as never;
});
afterAll(async () => app?.close());

const refsOf = (operation: Operation) => (operation.parameters ?? []).map((p) => p.$ref);
const byId = (id: string) => {
  const found = operations.find(({ operation }) => operation.operationId === id);
  expect(found, `${id} is not in the document`).toBeDefined();
  return found!.operation;
};

describe("the document declares the headers (#87)", () => {
  it("🔴 #87: Accept-Language is on every operation, as one shared parameter", () => {
    expect(operations.length).toBeGreaterThan(800);
    const without = operations
      .filter(
        ({ operation }) => !refsOf(operation).includes("#/components/parameters/AcceptLanguage"),
      )
      .map(({ method, path }) => `${method} ${path}`);
    expect(without).toEqual([]);
    const shared = (app.swagger() as { components: { parameters: Record<string, Parameter> } })
      .components.parameters.AcceptLanguage!;
    expect(shared).toMatchObject({ in: "header", name: "Accept-Language", required: false });
  });

  it("🔴 #87: X-Organization is on the back office's authenticated operations, and only there", () => {
    const wants = ({ path, operation }: (typeof operations)[number]) =>
      path.startsWith("/admin/") && operation["x-authorization"] !== "public";
    const has = (operation: Operation) =>
      refsOf(operation).includes("#/components/parameters/ActingOrganization");
    expect(operations.filter(wants).length).toBeGreaterThan(600);
    expect(operations.filter((o) => wants(o) !== has(o.operation)).map((o) => o.path)).toEqual([]);
    // The four that answer before a session exists do not read it.
    expect(
      operations.filter(
        ({ path, operation }) =>
          path.startsWith("/admin/") && operation["x-authorization"] === "public",
      ).length,
    ).toBe(4);
  });

  it("🔴 #87: convertReservation needs If-Match, in the form the order-draft writes use", () => {
    const wanted = { in: "header", name: "if-match", required: true };
    const convert = byId("convertReservation").parameters!.find((p) => p.name === "if-match");
    const draft = operations
      .find(
        ({ path, method }) => path === "/admin/orders/drafts/{id}/abandon" && method === "post",
      )!
      .operation.parameters!.find((p) => p.name === "if-match");
    expect(convert).toMatchObject(wanted);
    expect(convert).toEqual(draft);
    expect(Object.keys(byId("convertReservation")).filter((k) => k === "x-if-match")).toEqual([]);
  });
});

describe("the document declares the multipart bodies (#87)", () => {
  const UPLOADS = [
    "receiveLocalUpload",
    "uploadEditorMedia",
    "uploadFormFile",
    "uploadHelpdeskConversationAttachment",
    "uploadHelpdeskWidgetAttachment",
    "uploadImport",
    "uploadMedia",
    "uploadMyCaseDocument",
    "uploadMyHelpdeskTicketAttachment",
    "uploadMyOrderClaimEvidence",
    "uploadMyPaymentReceipt",
    "uploadOfflinePaymentReceipt",
    "uploadUgcAttachment",
  ];

  it("🔴 #87: exactly the routes that read a file part have a multipart body with a binary part", () => {
    const withBody = operations
      .filter(({ operation }) => operation.requestBody?.content["multipart/form-data"])
      .map(({ operation }) => operation.operationId)
      .sort();
    expect(withBody).toEqual(UPLOADS);
    for (const id of UPLOADS) {
      const schema = byId(id).requestBody!.content["multipart/form-data"]!.schema;
      expect(schema.properties.file, id).toMatchObject({ type: "string", format: "binary" });
      expect(schema.required, id).toContain("file");
    }
    expect(
      byId("uploadImport").requestBody!.content["multipart/form-data"]!.schema.properties,
    ).toHaveProperty("params");
    expect(byId("uploadMedia").requestBody!.required).toBe(true);
  });

  it("no route extension leaks into the document", () => {
    expect(JSON.stringify(app.swagger())).not.toMatch(/"x-multipart"|"x-if-match"/);
  });
});

describe("declaring them changed nothing a request meets (#87)", () => {
  it("an odd Accept-Language, and none at all, are both served", async () => {
    for (const language of [undefined, "fa,en;q=0.8", ";;;xx-@@, *;q=oops, ‮", "x".repeat(900)]) {
      const res = await app.inject({
        method: "GET",
        url: "/config/",
        headers: language === undefined ? {} : { "accept-language": language },
      });
      expect([language?.slice(0, 12), res.statusCode]).toEqual([language?.slice(0, 12), 200]);
    }
  });

  it("an operator with neither header is served; X-Organization is still read and still refused when wrong", async () => {
    const admin = await asAdmin(app);
    const get = (headers: Record<string, string>) =>
      app.inject({
        method: "GET",
        url: "/admin/auth/me",
        headers: { cookie: admin.cookie!, ...headers },
      });
    expect((await get({})).statusCode).toBe(200);
    expect((await get({ "accept-language": "zz-ZZ, *;q=0" })).statusCode).toBe(200);
    const refused = await get({ "x-organization": "no-such-organization" });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.key).toBe("authz.organization_unknown_or_not_a_member");
  });

  it("every back-office operation the document gives X-Organization reads it, and a public one does not", async () => {
    const admin = await asAdmin(app);
    const declared = operations.filter(
      ({ path, operation }) =>
        path.startsWith("/admin/") && operation["x-authorization"] !== "public",
    );
    expect(declared.length).toBeGreaterThan(600);
    // Every one, not a sample: the guard runs before validation and before the
    // handler, so a placeholder for a path parameter reaches it and nothing runs.
    const unread: string[] = [];
    for (const { method, path } of declared) {
      const res = await app.inject({
        method: method.toUpperCase() as "GET",
        url: path.replace(/\{[^}]+\}/g, "x"),
        headers: { cookie: admin.cookie!, "x-organization": "no-such-organization" },
      });
      if (
        res.statusCode !== 403 ||
        res.json().error?.key !== "authz.organization_unknown_or_not_a_member"
      ) {
        unread.push(`${method} ${path} -> ${res.statusCode}`);
      }
    }
    expect(unread).toEqual([]);
    const login = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      headers: { "x-organization": "no-such-organization" },
      payload: {},
    });
    expect(login.json().error?.key).not.toBe("authz.organization_unknown_or_not_a_member");
  });
});
