import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — GET /admin/auth/me tier fields + GET /admin/navigation filtering
 * (M26 T26.5). The `me` payload surfaces the capability tier so the panel can
 * show/hide developer-only UI; developer-only nav items hide from a super-admin.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");

describe("GET /admin/auth/me — developer tier surface", () => {
  let app: FastifyInstance;
  const cookie = (userId: string) => `access_token=${app.jwt.sign({ userId })}`;

  async function admin(adminRole: "SUPER_ADMIN" | "DEVELOPER" | "EDITOR") {
    const u = await prisma.user.create({
      data: {
        email: `a-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
        emailVerifiedAt: new Date(),
      },
    });
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return cookie(u.id);
  }
  const me = (c: string) =>
    app.inject({ method: "GET", url: "/admin/auth/me", headers: { cookie: c } });
  const nav = (c: string) =>
    app.inject({ method: "GET", url: "/admin/navigation?badges=false", headers: { cookie: c } });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("🔴 #172: twoFactor says whether the operator has a passkey, so the panel knows when to offer passkey step-up", async () => {
    const c = await admin("EDITOR");
    const userId = (app.jwt.decode(c.replace("access_token=", "")) as { userId: string }).userId;
    const before = (await me(c)).json().admin.twoFactor;
    expect(before.hasPasskey).toBe(false);

    await prisma.webAuthnCredential.create({
      data: {
        userId,
        credentialId: "cred-desk",
        publicKey: Buffer.from([9]).toString("base64"),
        transports: "internal",
      },
    });
    const after = (await me(c)).json().admin.twoFactor;
    expect(after).toMatchObject({ enabled: true, hasPasskey: true });
  });

  it("a DEVELOPER sees isDeveloper:true and the developer-only capabilities", async () => {
    const res = await me(await admin("DEVELOPER"));
    expect(res.statusCode).toBe(200);
    const { admin: a } = res.json();
    expect(a.roles).toContain("developer");
    expect(a.isDeveloper).toBe(true);
    expect(a.capabilities).toEqual(expect.arrayContaining(["instance:manage", "locales:manage"]));
  });

  it("a SUPER_ADMIN sees isDeveloper:false and NOT the developer-only capabilities", async () => {
    const res = await me(await admin("SUPER_ADMIN"));
    const { admin: a } = res.json();
    expect(a.roles).toContain("super_admin");
    expect(a.isDeveloper).toBe(false);
    expect(a.capabilities).not.toContain("instance:manage");
    expect(a.capabilities).not.toContain("locales:manage");
    // But it still holds every ordinary admin capability.
    expect(a.capabilities).toEqual(expect.arrayContaining(["settings:manage", "features:manage"]));
  });

  it("navigation hides the developer-only Instance item from a super-admin, shows it to a developer", async () => {
    const suNav = await nav(await admin("SUPER_ADMIN"));
    const suKeys = suNav
      .json()
      .groups.flatMap((g: { items: { key: string }[] }) => g.items.map((i) => i.key));
    expect(suKeys).toContain("system.settings");
    expect(suKeys).not.toContain("system.instance");

    const devNav = await nav(await admin("DEVELOPER"));
    const devKeys = devNav
      .json()
      .groups.flatMap((g: { items: { key: string }[] }) => g.items.map((i) => i.key));
    expect(devKeys).toContain("system.instance");
  });

  it("the me payload never leaks credential material", async () => {
    const res = await me(await admin("SUPER_ADMIN"));
    const body = res.body;
    expect(body).not.toContain("passwordHash");
    // One key names the password without carrying it: the boolean that says it
    // must be changed (IDEA-71.1). Any other mention is material, or a new
    // field that has to answer this test.
    expect(body.replace('"passwordChangeRequired":false', "")).not.toContain("password");
    expect(res.json().admin.passwordChangeRequired).toBe(false);
    expect(body).not.toContain("$argon2");
  });
});
