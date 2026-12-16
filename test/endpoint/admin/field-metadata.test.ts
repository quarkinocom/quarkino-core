import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The field metadata contract, through the wire (M35 T35.3a).
 *
 * The shape itself is unit-tested next door. What this file asserts is the part
 * only a running app can answer: that all five surfaces really do serve the same
 * shape, that each is gated by its own surface's read permission, and that a
 * content type created a moment ago has metadata without a restart.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { ACTING_ORGANIZATION_HEADER } =
  await import("../../../src/services/organization/acting-organization.js");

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

const unique = () => Math.random().toString(36).slice(2, 10);

async function get(url: string, cookie: string, headers: Record<string, string> = {}) {
  return app.inject({ method: "GET", url, headers: { cookie, ...headers } });
}

/** A content type with one field, created through the API — never seeded. */
async function contentTypeThroughTheApi(cookie: string, key: string) {
  const field = await app.inject({
    method: "POST",
    url: "/admin/content-fields",
    headers: { cookie },
    payload: { key: `f_${unique()}`, label: "Headline", type: "TEXT", maxLength: 120 },
  });
  expect(field.statusCode).toBe(201);
  const type = await app.inject({
    method: "POST",
    url: "/admin/content-types",
    headers: { cookie },
    payload: { key, name: "Announcement", kind: "COLLECTION" },
  });
  expect(type.statusCode).toBe(201);
  const attached = await app.inject({
    method: "POST",
    url: `/admin/content-types/${type.json().contentType.id}/fields`,
    headers: { cookie },
    payload: { fieldId: field.json().field.id, required: true },
  });
  expect(attached.statusCode).toBeLessThan(300);
  return key;
}

describe("GET /admin/field-metadata/content/{key} — a resource's fields, in one shape", () => {
  it("serves a content type created a moment ago, with no deploy (AC5)", async () => {
    const admin = await asAdmin(app);
    const key = await contentTypeThroughTheApi(admin.cookie, `ann-${unique()}`);

    const metadata = await get(`/admin/field-metadata/content/${key}`, admin.cookie);
    expect(metadata.statusCode).toBe(200);
    const body = metadata.json();
    expect(body.surface).toBe("content");
    expect(body.resource).toBe(key);
    expect(body.fields).toHaveLength(1);
    // Content types are DATA, so their metadata is READ rather than registered
    // — the same property the permission catalog has for the same reason.
    expect(body.fields[0]).toMatchObject({
      type: "text",
      kind: "string",
      label: "Headline",
      required: true,
    });
    expect(body.fields[0].config.maxLength).toBe(120);
  });

  it("gives every surface the same field signature (AC1)", async () => {
    const admin = await asAdmin(app);
    const contentKey = await contentTypeThroughTheApi(admin.cookie, `ann-${unique()}`);
    await app.inject({
      method: "POST",
      url: "/admin/profile-fields",
      headers: { cookie: admin.cookie },
      payload: { key: "national_id", type: "text", label: "National ID" },
    });
    await prisma.setting.create({
      data: { key: "site_name", group: "general", label: "Site name", type: "TEXT" },
    });

    const documents = await Promise.all([
      get(`/admin/field-metadata/content/${contentKey}`, admin.cookie),
      get("/admin/field-metadata/setting/general", admin.cookie),
      get("/admin/field-metadata/profile", admin.cookie),
    ]);
    const signatures = new Set<string>();
    for (const response of documents) {
      expect(response.statusCode).toBe(200);
      // `groups` joined the document in M58 T58.7 — the group ORDER, once per
      // document, because a panel drawing tabs needs the sequence and a field
      // only knows which group it is in.
      expect(Object.keys(response.json()).sort()).toEqual([
        "fields",
        "groups",
        "resource",
        "surface",
      ]);
      for (const field of response.json().fields) {
        signatures.add(Object.keys(field).sort().join(","));
      }
    }
    // Three surfaces, one signature. A surface-specific key is a second screen
    // the panel has to know about, which is the thing this contract removes.
    expect([...signatures]).toHaveLength(1);
  });

  it("404s a resource that does not exist, without inventing an empty one", async () => {
    const admin = await asAdmin(app);
    expect((await get("/admin/field-metadata/content/nope", admin.cookie)).statusCode).toBe(404);
    expect((await get("/admin/field-metadata/form/nope", admin.cookie)).statusCode).toBe(404);
    expect((await get("/admin/field-metadata/spec/nope", admin.cookie)).statusCode).toBe(404);
    expect((await get("/admin/field-metadata/setting/nope", admin.cookie)).statusCode).toBe(404);
  });
});

describe("each surface's metadata answers to that surface's permission", () => {
  // Two of the four, not four. `asAdmin(["content:manage"])` resolves to the
  // system role `editor`, which also holds `forms:manage` and `specs:manage` —
  // so this actor cannot be refused `/form` or `/spec` and those two answer 404,
  // not 403. The full 5x5 matrix, with roles minted to hold exactly one
  // capability, is in `field-metadata-endpoints.test.ts` (#641).
  it("lets a content editor read content metadata and refuses settings and profile", async () => {
    const editor = await asAdmin(app, ["content:manage"]);
    await contentTypeThroughTheApi(editor.cookie, "ann-gate");

    expect((await get("/admin/field-metadata/content/ann-gate", editor.cookie)).statusCode).toBe(
      200,
    );
    // Reading what a settings group asks is a settings right, not a content
    // one. A single route picking its permission out of a path parameter is
    // exactly the gate that is wrong once and nobody notices.
    for (const path of ["/setting/general", "/profile"]) {
      expect((await get(`/admin/field-metadata${path}`, editor.cookie)).statusCode, path).toBe(403);
    }
  });

  it("refuses a signed-out caller", async () => {
    const anonymous = await app.inject({ method: "GET", url: "/admin/field-metadata/profile" });
    expect(anonymous.statusCode).toBe(401);
  });
});

describe("every surface speaks the reader's language (T35.3c)", () => {
  it("localises a setting's label, and stamps Content-Language", async () => {
    const admin = await asAdmin(app);
    await prisma.setting.create({
      data: { key: "site_name", group: "general", label: "Site name", type: "TEXT" },
    });
    await prisma.translation.create({
      data: {
        entityType: "setting",
        entityId: "site_name",
        field: "label",
        locale: "fa",
        value: "نام سایت",
      },
    });

    const farsi = await get("/admin/field-metadata/setting/general?locale=fa", admin.cookie);
    expect(farsi.statusCode).toBe(200);
    expect(farsi.json().fields[0].label).toBe("نام سایت");
    // Stamped by the locale plugin on the way out, for every response — this
    // asserts the metadata routes are inside that, not that they do it
    // themselves (AC1).
    expect(farsi.headers["content-language"]).toBe("fa");
  });

  it("falls back to the authored label, never to a key and never to a 500 (AC2)", async () => {
    const admin = await asAdmin(app);
    await prisma.setting.create({
      data: { key: "site_name", group: "general", label: "Site name", type: "TEXT" },
    });
    const farsi = await get("/admin/field-metadata/setting/general?locale=fa", admin.cookie);
    expect(farsi.statusCode).toBe(200);
    expect(farsi.json().fields[0].label).toBe("Site name");
  });
});

describe("readOnly reports a rule that already exists (AC4)", () => {
  /** An admin acting inside an organisation, not at the instance. */
  async function tenantAdmin() {
    const organization = await prisma.organization.create({
      data: { key: `org_${unique()}`, name: "Tenant" },
    });
    const role = await prisma.role.create({
      data: {
        key: `r_${unique()}`,
        name: "Tenant admin",
        level: 40,
        capabilities: { create: [{ capability: "settings:manage" }] },
      },
    });
    const user = await prisma.user.create({
      data: { email: `t-${unique()}@x.com`, role: "ADMIN", emailVerifiedAt: new Date() },
    });
    await prisma.membership.create({
      data: { userId: user.id, organizationId: organization.id, roleId: role.id },
    });
    await invalidateUser(user.id);
    return {
      cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
      header: { [ACTING_ORGANIZATION_HEADER]: organization.key },
    };
  }

  it("flags a key the instance keeps, and the write path refuses the same key", async () => {
    await prisma.setting.create({
      data: { key: "vat_inclusive", group: "commerce", label: "VAT inclusive", type: "BOOLEAN" },
    });
    await prisma.setting.create({
      data: { key: "site_name", group: "general", label: "Site name", type: "TEXT" },
    });
    const tenant = await tenantAdmin();

    const kept = await get("/admin/field-metadata/setting/commerce", tenant.cookie, tenant.header);
    expect(kept.statusCode).toBe(200);
    expect(kept.json().fields[0].readOnly).toBe(true);

    // Derived, not declared. The flag has to agree with a refusal that already
    // happens, or it is a second source of truth about permission — the exact
    // failure this milestone exists to end.
    const refused = await app.inject({
      method: "PUT",
      url: "/admin/settings/vat_inclusive",
      headers: { cookie: tenant.cookie, ...tenant.header },
      payload: { value: false },
    });
    expect(refused.statusCode).toBeGreaterThanOrEqual(400);

    const theirs = await get("/admin/field-metadata/setting/general", tenant.cookie, tenant.header);
    expect(theirs.json().fields[0].readOnly).toBe(false);
  });

  it("flags nothing read-only at the instance, where there is nothing to override", async () => {
    await prisma.setting.create({
      data: { key: "vat_inclusive", group: "commerce", label: "VAT inclusive", type: "BOOLEAN" },
    });
    const admin = await asAdmin(app);
    const document = await get("/admin/field-metadata/setting/commerce", admin.cookie);
    expect(document.json().fields[0].readOnly).toBe(false);
  });
});
