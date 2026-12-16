import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T9.2 — granular admin RBAC: a full role × route-group allow/deny matrix.

/** One representative GET route per capability-guarded admin group. */
const GROUP_ROUTE = {
  content: "/admin/content-fields",
  media: "/admin/media/",
  forms: "/admin/forms",
  submissions: "/admin/submissions",
  orders: "/admin/orders",
  shipping: "/admin/shipping/zones",
  coupons: "/admin/coupons",
  newsletter: "/admin/newsletter/subscribers",
  menus: "/admin/menus",
  taxonomies: "/admin/taxonomies",
  specs: "/admin/spec-forms",
  notifications: "/admin/notifications/channels",
  users: "/admin/users",
  settings: "/admin/settings",
  audit: "/admin/audit-logs",
} satisfies Record<string, string>;
type AdminGroup = keyof typeof GROUP_ROUTE;
const ALL_GROUPS = Object.keys(GROUP_ROUTE) as AdminGroup[];

/**
 * Which groups each role may reach; the rest must be 403.
 *
 * The key type used to be `Exclude<AdminRole, "SUPER_ADMIN">`. `AdminRole` was
 * the enum #537 dropped — the name has been dangling here ever since, unnoticed
 * because nothing compiled this file (#543). The three keys survive as system
 * ROLES, which is what they name now.
 */
type OperationalRole = "EDITOR" | "FULFILLMENT" | "SUPPORT";
const ALLOWED: Record<OperationalRole, AdminGroup[]> = {
  EDITOR: ["content", "media", "forms", "menus", "taxonomies", "specs"],
  FULFILLMENT: ["orders", "shipping", "coupons"],
  SUPPORT: ["submissions", "newsletter"],
};

describe("admin RBAC (T9.2)", () => {
  let app: FastifyInstance;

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
  });

  async function admin(adminRole: string | null) {
    const u = await prisma.user.create({
      data: {
        email: `${adminRole ?? "legacy"}-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return { id: u.id, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }
  const get = (url: string, cookie: string) =>
    app.inject({ method: "GET", url, headers: { cookie } });

  it("SUPER_ADMIN reaches every admin group", async () => {
    const { cookie } = await admin("SUPER_ADMIN");
    for (const g of ALL_GROUPS) {
      expect((await get(GROUP_ROUTE[g], cookie)).statusCode, `super → ${g}`).toBe(200);
    }
  });

  it("an admin assigned super_admin holds full admin access", async () => {
    const { cookie } = await admin(null);
    for (const g of ALL_GROUPS) {
      expect((await get(GROUP_ROUTE[g], cookie)).statusCode, `legacy → ${g}`).toBe(200);
    }
  });

  for (const role of ["EDITOR", "FULFILLMENT", "SUPPORT"] as const) {
    it(`${role} reaches only its groups; the rest are 403`, async () => {
      const { cookie } = await admin(role);
      for (const g of ALL_GROUPS) {
        const status = (await get(GROUP_ROUTE[g], cookie)).statusCode;
        if (ALLOWED[role].includes(g)) {
          expect(status, `${role} allowed → ${g}`).toBe(200);
        } else {
          expect(status, `${role} denied → ${g}`).toBe(403);
        }
      }
    });
  }

  it("GET /admin/me returns the caller's role + capabilities", async () => {
    const editor = await admin("EDITOR");
    const res = await get("/admin/me", editor.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ role: "ADMIN", roles: ["editor"] });
    expect(res.json().capabilities).toEqual(
      expect.arrayContaining(["content:manage", "media:manage", "forms:manage"]),
    );
    expect(res.json().capabilities).not.toContain("orders:manage");

    // A super-admin sees the full capability set.
    const superCaps = (await get("/admin/me", (await admin("SUPER_ADMIN")).cookie)).json()
      .capabilities;
    expect(superCaps).toContain("users:manage");
    expect(superCaps).toContain("settings:manage");
  });

  it("guards the surface: 401 without a token, 403 for a customer", async () => {
    expect((await app.inject({ method: "GET", url: "/admin/users" })).statusCode).toBe(401);
    const customer = await prisma.user.create({ data: { email: "c@x.com" } });
    const res = await get("/admin/users", `access_token=${app.jwt.sign({ userId: customer.id })}`);
    expect(res.statusCode).toBe(403);
  });

  // `PATCH /admin/users/:id/admin-role` is gone (#537). Assignment lives on
  // `PUT /admin/users/:id/roles`, whose scenarios — a non-privileged caller
  // refused, the lock-out floor, an unknown role — are in test/endpoint/roles/.
});
