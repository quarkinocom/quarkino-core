import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// Full-flow M4 close-out (T4.11): admin settings → public read; admin user
// lifecycle (list → edit → deactivate/revoke → delete/scrub).

describe("M4 full flow (T4.11)", () => {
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

  it("settings: admin sets a title + logo → the public read reflects them", async () => {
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
    await app.inject({
      method: "POST",
      url: "/admin/settings",
      headers: H(),
      payload: {
        key: "site_title",
        group: "general",
        label: "Title",
        type: "TEXT",
        value: "Demo Site",
        isPublic: true,
      },
    });
    await app.inject({
      method: "POST",
      url: "/admin/settings",
      headers: H(),
      payload: {
        key: "logo",
        group: "branding",
        label: "Logo",
        type: "IMAGE",
        value: asset.id,
        isPublic: true,
      },
    });

    const { settings } = (await app.inject({ method: "GET", url: "/settings" })).json();
    expect(settings.general.site_title).toBe("Demo Site");
    expect(settings.branding.logo).toMatch(
      new RegExp(`^http://localhost:4000/media/${asset.id}/webp/.+-[0-9a-f]{16}\\.webp$`),
    );
  });

  it("users: list → edit → deactivate (revoke) → reactivate → delete (scrub)", async () => {
    const buyer = await prisma.user.create({
      data: { email: "buyer@x.com", firstName: "Bea", phone: "+393401110000" },
    });
    await prisma.refreshToken.create({
      data: { userId: buyer.id, tokenHash: "tok", expiresAt: new Date(Date.now() + 8.64e7) },
    });

    // list includes the buyer
    const list = await app.inject({ method: "GET", url: "/admin/users?q=buyer", headers: H() });
    expect(list.json().total).toBe(1);

    // edit
    const edited = await app.inject({
      method: "PATCH",
      url: `/admin/users/${buyer.id}`,
      headers: H(),
      payload: { firstName: "Beatrice" },
    });
    expect(edited.json().user.firstName).toBe("Beatrice");

    // deactivate → sessions die
    const deact = await app.inject({
      method: "POST",
      url: `/admin/users/${buyer.id}/deactivate`,
      headers: H(),
    });
    expect(deact.json().user.status).toBe("DISABLED");
    expect(
      (await prisma.refreshToken.findUnique({ where: { tokenHash: "tok" } }))?.revokedAt,
    ).not.toBeNull();

    // reactivate
    const react = await app.inject({
      method: "POST",
      url: `/admin/users/${buyer.id}/activate`,
      headers: H(),
    });
    expect(react.json().user.status).toBe("ACTIVE");

    // delete → scrubbed + gone
    expect(
      (await app.inject({ method: "DELETE", url: `/admin/users/${buyer.id}`, headers: H() }))
        .statusCode,
    ).toBe(204);
    const row = await prisma.user.findUnique({ where: { id: buyer.id } });
    expect(row?.deletedAt).not.toBeNull();
    expect(row?.email).toMatch(/^deleted\+/);
    expect(row?.firstName).toBeNull();
    expect(
      (await app.inject({ method: "GET", url: `/admin/users/${buyer.id}`, headers: H() }))
        .statusCode,
    ).toBe(404);
  });
});
