import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The rules an upload is accepted under, as an operator surface (M36 T36.1d).
 *
 * The generic classes come from `describeCrud`. What is written out here is
 * what is genuinely this resource's own: that a policy is media CONFIGURATION
 * rather than a media action, that its key is an address and cannot be
 * re-pointed, that a system policy and a referenced policy cannot be deleted,
 * and that a loosened limit leaves a trace saying which way it moved.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout } = await import("../../helpers/actors.js");
const { describeCrud } = await import("../../helpers/crud.js");
const { expectError } = await import("../../helpers/contract.js");
const { POLICY_KEY } = await import("../../../src/services/media/policy-defaults.js");
const { AuditAction } = await import("../../../src/services/audit/audit.service.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

let keySequence = 0;
const freshKey = () => `passports_${(keySequence += 1)}_${Math.floor(Math.random() * 1e6)}`;

describeCrud(() => app, {
  resource: "admin upload policies",
  base: "/admin/upload-policies",
  model: "uploadPolicy",
  authorized: () => asAdmin(app, ["media:manage"]),
  unauthorized: () => asAdminWithout(app, "media:manage"),
  create: {
    payload: () => ({ key: freshKey(), name: "Passports", maxBytes: 5_242_880 }),
    persisted: (payload) => ({ key: payload.key, name: "Passports", maxBytes: 5_242_880 }),
    // An uppercase key is refused: a key is an address, and every field
    // configuration points at it.
    invalid: { payload: { key: "Passports!", name: "Passports", maxBytes: 1 }, field: "key" },
  },
  update: { payload: () => ({ name: "Passport scans" }), method: "PATCH" },
  remove: {},
  idFrom: (body) => (body as { policy?: { id?: string } }).policy?.id,
});

describe("PATCH /admin/upload-policies/{id} — what is this resource's own (T36.1d)", () => {
  const admin = () => asAdmin(app, ["media:manage"]);

  async function createPolicy(overrides: Record<string, unknown> = {}) {
    const actor = await admin();
    const response = await app.inject({
      method: "POST",
      url: "/admin/upload-policies",
      headers: { cookie: actor.cookie },
      payload: { key: freshKey(), name: "Passports", maxBytes: 5_242_880, ...overrides },
    });
    return { actor, response, policy: response.json().policy as { id: string; key: string } };
  }

  describe("AC3 — the surface is gated, and on the right verb", () => {
    it("refuses an anonymous caller with 401 and an unprivileged one with 403", async () => {
      const anonymous = await app.inject({ method: "GET", url: "/admin/upload-policies" });
      expect(anonymous.statusCode).toBe(401);

      const weak = await asAdminWithout(app, "media:manage");
      const forbidden = await app.inject({
        method: "POST",
        url: "/admin/upload-policies",
        headers: { cookie: weak.cookie },
        payload: { key: freshKey(), name: "X", maxBytes: 10 },
      });
      expect(forbidden.statusCode).toBe(403);
    });
  });

  describe("AC1 — a change is audited with the limits before and after", () => {
    it("records the create with the limits it started at", async () => {
      const { policy } = await createPolicy();
      const row = await prisma.auditLog.findFirst({
        where: { action: AuditAction.UploadPolicyCreate, targetId: policy.id },
      });
      expect(row).not.toBeNull();
      expect(row!.metadata).toMatchObject({ after: { maxBytes: 5_242_880 } });
    });

    it("records a LOOSENED limit as a before/after pair, not merely as an edit", async () => {
      const { actor, policy } = await createPolicy();

      const patched = await app.inject({
        method: "PATCH",
        url: `/admin/upload-policies/${policy.id}`,
        headers: { cookie: actor.cookie },
        payload: { maxBytes: 104_857_600 },
      });
      expect(patched.statusCode).toBe(200);

      const row = await prisma.auditLog.findFirst({
        where: { action: AuditAction.UploadPolicyUpdate, targetId: policy.id },
      });
      // "Somebody edited the policy" does not say which way it moved. A policy
      // is a security boundary, so the audit has to answer that.
      expect(row!.metadata).toMatchObject({
        before: { maxBytes: 5_242_880 },
        after: { maxBytes: 104_857_600 },
      });
      expect(row!.actorId).toBe(actor.user.id);
    });
  });

  describe("AC2 — a seeded system policy cannot be deleted", () => {
    it("refuses with a keyed 409 naming the policy", async () => {
      const actor = await admin();
      const seeded = await prisma.uploadPolicy.findUniqueOrThrow({
        where: { key: POLICY_KEY.Default },
      });
      const response = await app.inject({
        method: "DELETE",
        url: `/admin/upload-policies/${seeded.id}`,
        headers: { cookie: actor.cookie },
      });
      expect(response.statusCode).toBe(409);
      expectError(response, 409);
      // …and it is still there, which is the point: it is what every upload
      // path falls back to.
      expect(await prisma.uploadPolicy.count({ where: { id: seeded.id } })).toBe(1);
    });
  });

  describe("the key is an address, not a label", () => {
    it("refuses an attempt to change it rather than ignoring it", async () => {
      const { actor, policy } = await createPolicy();
      const response = await app.inject({
        method: "PATCH",
        url: `/admin/upload-policies/${policy.id}`,
        headers: { cookie: actor.cookie },
        payload: { key: "renamed" },
      });
      // `additionalProperties: false`, so this is a 400 rather than a quiet
      // no-op that leaves the operator thinking the rename worked.
      expect(response.statusCode).toBe(400);
      const after = await prisma.uploadPolicy.findUniqueOrThrow({ where: { id: policy.id } });
      expect(after.key).toBe(policy.key);
    });
  });

  describe("AC4 — a loosened policy applies to subsequent uploads only", () => {
    it("leaves an asset already accepted pointing at the policy it passed", async () => {
      const { actor, policy } = await createPolicy();
      const asset = await prisma.asset.create({
        data: {
          organizationId: "org_root",
          kind: "RAW",
          storageKey: "media/t36-1d.pdf",
          mimeType: "application/pdf",
          sizeBytes: 9,
          originalName: "t36-1d.pdf",
          checksum: "t36-1d",
          uploadPolicyId: policy.id,
        },
      });

      await app.inject({
        method: "PATCH",
        url: `/admin/upload-policies/${policy.id}`,
        headers: { cookie: actor.cookie },
        payload: { maxBytes: 1, allowedMimeTypes: ["image/png"] },
      });

      const after = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
      expect(after.uploadPolicyId).toBe(policy.id);
      expect(after.mimeType).toBe("application/pdf");
    });
  });

  describe("the bounds are validated as bounds, not merely as numbers", () => {
    it("refuses an inverted range with a keyed 422 naming the field", async () => {
      const actor = await admin();
      const response = await app.inject({
        method: "POST",
        url: "/admin/upload-policies",
        headers: { cookie: actor.cookie },
        payload: { key: freshKey(), name: "Bad", minBytes: 500, maxBytes: 100 },
      });
      expect(response.statusCode).toBe(422);
      expect(response.json().error.details.fields).toHaveProperty("maxBytes");
    });

    it("refuses a fractional size at the schema, before the validator sees it", async () => {
      const actor = await admin();
      const response = await app.inject({
        method: "POST",
        url: "/admin/upload-policies",
        headers: { cookie: actor.cookie },
        payload: { key: freshKey(), name: "Bad", maxBytes: 10.5 },
      });
      expect(response.statusCode).toBe(400);
    });

    it("refuses an unparseable MIME type", async () => {
      const actor = await admin();
      const response = await app.inject({
        method: "POST",
        url: "/admin/upload-policies",
        headers: { cookie: actor.cookie },
        payload: {
          key: freshKey(),
          name: "Bad",
          maxBytes: 100,
          allowedMimeTypes: ["not a mime"],
        },
      });
      expect(response.statusCode).toBe(422);
    });
  });

  describe("the read carries what a deletion has to answer for", () => {
    it("reports how many assets were accepted under the policy", async () => {
      const { actor, policy } = await createPolicy();
      await prisma.asset.create({
        data: {
          organizationId: "org_root",
          kind: "RAW",
          storageKey: "media/t36-1d-count.pdf",
          mimeType: "application/pdf",
          sizeBytes: 9,
          originalName: "c.pdf",
          checksum: "t36-1d-count",
          uploadPolicyId: policy.id,
        },
      });

      const response = await app.inject({
        method: "GET",
        url: `/admin/upload-policies/${policy.id}`,
        headers: { cookie: actor.cookie },
      });
      expect(response.json().policy.assetCount).toBe(1);
    });
  });
});
