import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T4.8 — admin settings CRUD (dynamic typed fields).

describe("admin settings API", () => {
  let app: FastifyInstance;
  let adminCookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });
  const create = (body: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/admin/settings", headers: H(), payload: body });

  it("guards every route (401 without a token, 403 for a customer)", async () => {
    expect((await app.inject({ method: "GET", url: "/admin/settings" })).statusCode).toBe(401);
    const customer = await prisma.user.create({ data: { email: "c@x.com" } });
    const res = await app.inject({
      method: "GET",
      url: "/admin/settings",
      headers: { cookie: `access_token=${app.jwt.sign({ userId: customer.id })}` },
    });
    expect(res.statusCode).toBe(403);
  });

  it("creates a typed setting, lists it, and reads it back", async () => {
    const res = await create({
      key: "site_title",
      group: "general",
      label: "Site title",
      type: "TEXT",
      value: "Quarkino Demo",
      isPublic: true,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().setting).toMatchObject({ key: "site_title", value: "Quarkino Demo" });

    const list = await app.inject({ method: "GET", url: "/admin/settings", headers: H() });
    expect(list.json().settings).toHaveLength(1);

    const one = await app.inject({
      method: "GET",
      url: "/admin/settings/site_title",
      headers: H(),
    });
    expect(one.json().setting.label).toBe("Site title");
  });

  it("rejects a duplicate key (409) and a value that fails its type (422)", async () => {
    await create({ key: "contact_email", group: "contact", label: "Email", type: "EMAIL" });
    expect(
      (await create({ key: "contact_email", group: "contact", label: "E", type: "TEXT" }))
        .statusCode,
    ).toBe(409);

    const bad = await create({
      key: "phone",
      group: "contact",
      label: "Phone",
      type: "PHONE",
      value: "123",
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error.details.fields.value).toMatch(/phone/i);
  });

  it("validates an IMAGE value against a real IMAGE asset", async () => {
    const bad = await create({
      key: "logo",
      group: "branding",
      label: "Logo",
      type: "IMAGE",
      value: "no-such-asset",
    });
    expect(bad.statusCode).toBe(422);

    const asset = await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: "media/logo.png",
        mimeType: "image/png",
        sizeBytes: 1,
        originalName: "logo.png",
        checksum: "logo",
      },
    });
    const ok = await create({
      key: "logo",
      group: "branding",
      label: "Logo",
      type: "IMAGE",
      value: asset.id,
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().setting.value).toBe(asset.id);
  });

  it("updates a setting's value (re-validated) and deletes it; unknown key → 404", async () => {
    await create({
      key: "site_title",
      group: "general",
      label: "Site title",
      type: "TEXT",
      value: "A",
    });

    const patch = await app.inject({
      method: "PATCH",
      url: "/admin/settings/site_title",
      headers: H(),
      payload: { value: "B", isPublic: true },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().setting).toMatchObject({ value: "B", isPublic: true, label: "Site title" });

    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/admin/settings/nope",
          headers: H(),
          payload: { label: "X" },
        })
      ).statusCode,
    ).toBe(404);

    const del = await app.inject({
      method: "DELETE",
      url: "/admin/settings/site_title",
      headers: H(),
    });
    expect(del.statusCode).toBe(204);
    expect(
      (await app.inject({ method: "GET", url: "/admin/settings/site_title", headers: H() }))
        .statusCode,
    ).toBe(404);
  });
});
