import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

/**
 * M26 T26.3 — install-level settings groups (`instance`, requiring
 * `instance:manage`) are readable and editable ONLY by the developer/owner tier.
 * A SUPER_ADMIN never sees the group in a list/read, and cannot write it.
 */
describe("developer-gated settings groups", () => {
  let app: FastifyInstance;
  const cookie = (userId: string) => `access_token=${app.jwt.sign({ userId })}`;

  async function admin(adminRole: "SUPER_ADMIN" | "DEVELOPER") {
    const u = await prisma.user.create({
      data: {
        email: `a-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return cookie(u.id);
  }

  // A benign install-level setting to prove the gate.
  async function seedInstanceKey() {
    await prisma.setting.create({
      data: {
        key: "instance_display_name",
        group: "instance",
        label: "Instance display name",
        type: "TEXT",
        value: "Quarkino Demo",
        isPublic: false,
        sortOrder: 0,
      },
    });
  }
  // An ordinary, ungated setting (settings:manage) for the no-regression check.
  async function seedGeneralKey() {
    await prisma.setting.create({
      data: {
        key: "site_title",
        group: "general",
        label: "Site title",
        type: "TEXT",
        value: "Demo Site",
        isPublic: true,
        sortOrder: 1,
      },
    });
  }

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("S1 — list omits the instance group for a SUPER_ADMIN, includes it for a DEVELOPER", async () => {
    await seedInstanceKey();
    await seedGeneralKey();

    const su = await admin("SUPER_ADMIN");
    const suList = await app.inject({
      method: "GET",
      url: "/admin/settings",
      headers: { cookie: su },
    });
    const suKeys = suList.json().settings.map((s: { key: string }) => s.key);
    expect(suKeys).toContain("site_title");
    expect(suKeys).not.toContain("instance_display_name");

    const dev = await admin("DEVELOPER");
    const devList = await app.inject({
      method: "GET",
      url: "/admin/settings",
      headers: { cookie: dev },
    });
    const devKeys = devList.json().settings.map((s: { key: string }) => s.key);
    expect(devKeys).toEqual(expect.arrayContaining(["site_title", "instance_display_name"]));
  });

  it("S2 — reading an instance key is 404 for a SUPER_ADMIN, 200 for a DEVELOPER", async () => {
    await seedInstanceKey();

    const su = await admin("SUPER_ADMIN");
    const suRead = await app.inject({
      method: "GET",
      url: "/admin/settings/instance_display_name",
      headers: { cookie: su },
    });
    expect(suRead.statusCode).toBe(404);

    const dev = await admin("DEVELOPER");
    const devRead = await app.inject({
      method: "GET",
      url: "/admin/settings/instance_display_name",
      headers: { cookie: dev },
    });
    expect(devRead.statusCode).toBe(200);
    expect(devRead.json().setting.value).toBe("Quarkino Demo");
  });

  it("S3 — writing an instance key is 403 for a SUPER_ADMIN; a DEVELOPER round-trips", async () => {
    await seedInstanceKey();

    const su = await admin("SUPER_ADMIN");
    const suWrite = await app.inject({
      method: "PATCH",
      url: "/admin/settings/instance_display_name",
      headers: { cookie: su },
      payload: { value: "hijacked" },
    });
    expect(suWrite.statusCode).toBe(403);
    // The value is untouched.
    expect(
      (await prisma.setting.findUnique({ where: { key: "instance_display_name" } }))?.value,
    ).toBe("Quarkino Demo");

    const dev = await admin("DEVELOPER");
    const devWrite = await app.inject({
      method: "PATCH",
      url: "/admin/settings/instance_display_name",
      headers: { cookie: dev },
      payload: { value: "Second Site" },
    });
    expect(devWrite.statusCode).toBe(200);
    const reread = await app.inject({
      method: "GET",
      url: "/admin/settings/instance_display_name",
      headers: { cookie: dev },
    });
    expect(reread.json().setting.value).toBe("Second Site");
  });

  it("S4 — a SUPER_ADMIN cannot create into or delete from the instance group", async () => {
    await seedInstanceKey();
    const su = await admin("SUPER_ADMIN");

    const create = await app.inject({
      method: "POST",
      url: "/admin/settings",
      headers: { cookie: su },
      payload: { key: "instance_secret_thing", group: "instance", label: "x", type: "TEXT" },
    });
    expect(create.statusCode).toBe(403);
    expect(await prisma.setting.findUnique({ where: { key: "instance_secret_thing" } })).toBeNull();

    const del = await app.inject({
      method: "DELETE",
      url: "/admin/settings/instance_display_name",
      headers: { cookie: su },
    });
    expect(del.statusCode).toBe(403);
    expect(
      await prisma.setting.findUnique({ where: { key: "instance_display_name" } }),
    ).not.toBeNull();
  });

  it("S5 — a SUPER_ADMIN cannot re-group an ordinary key into the instance group", async () => {
    await seedGeneralKey();
    const su = await admin("SUPER_ADMIN");
    const res = await app.inject({
      method: "PATCH",
      url: "/admin/settings/site_title",
      headers: { cookie: su },
      payload: { group: "instance" },
    });
    expect(res.statusCode).toBe(403);
    expect((await prisma.setting.findUnique({ where: { key: "site_title" } }))?.group).toBe(
      "general",
    );
  });

  it("S6 — ordinary (settings:manage) groups remain fully usable by a SUPER_ADMIN", async () => {
    await seedGeneralKey();
    const su = await admin("SUPER_ADMIN");

    const read = await app.inject({
      method: "GET",
      url: "/admin/settings/site_title",
      headers: { cookie: su },
    });
    expect(read.statusCode).toBe(200);

    const write = await app.inject({
      method: "PATCH",
      url: "/admin/settings/site_title",
      headers: { cookie: su },
      payload: { value: "New Title" },
    });
    expect(write.statusCode).toBe(200);
    expect(write.json().setting.value).toBe("New Title");
  });
});
