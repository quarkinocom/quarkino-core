import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Round 2 of the people desk (#6): F-282, F-283, F-284, F-285, F-293.
 *   PATCH /admin/users/{id}/email   → docs/endpoints/scenarios/admin-users/PATCH_admin_users_id_email.md
 *   PATCH /admin/users/{id}         → …/PATCH_admin_users_id.md
 *   POST  /admin/users/             → …/POST_admin_users.md
 *   GET   /admin/users/{id}         → …/GET_admin_users_id.md
 *   GET   /admin/users/export       → …/GET_admin_users_export.md
 *   PATCH /admin/users/{id}/role    → …/PATCH_admin_users_id_role.md
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

/** Makes the address pre-check blind, as two requests that both read "free" are. */
const blind = vi.hoisted(() => ({ emailRead: false }));
vi.mock("../../../src/repositories/user/user.repository.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../../../src/repositories/user/user.repository.js")>();
  return {
    ...real,
    findUserByEmail: (...args: Parameters<typeof real.findUserByEmail>) =>
      blind.emailRead ? Promise.resolve(null) : real.findUserByEmail(...args),
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  blind.emailRead = false;
});

const rnd = () => Math.random().toString(36).slice(2, 10);
const call = (method: "GET" | "POST" | "PATCH", url: string, cookie: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

describe("PATCH /admin/users/{id}/email — F-282: the notice follows the write", () => {
  it("🔴 F-282: an address lost to a race is not announced to the old one", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await prisma.user.create({ data: { email: `old-${rnd()}@x.com` } });
    const taken = `taken-${rnd()}@x.com`;
    await prisma.user.create({ data: { email: taken } });
    blind.emailRead = true;
    const res = await call("PATCH", `/admin/users/${person.id}/email`, admin.cookie, {
      email: taken,
    });
    expect(res.statusCode, res.body).toBe(409);
    const told = mockNotify.notify.mock.calls.filter(
      (c) => c[0] === "account.email_changed_by_support",
    );
    expect(told, "the old address was told of a move that never happened").toHaveLength(0);
  });

  it("F-282: a successful change still tells the OLD address", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const old = `old-${rnd()}@x.com`;
    const person = await prisma.user.create({ data: { email: old, firstName: "Sofia" } });
    const res = await call("PATCH", `/admin/users/${person.id}/email`, admin.cookie, {
      email: `new-${rnd()}@x.com`,
    });
    expect(res.statusCode, res.body).toBe(200);
    const told = mockNotify.notify.mock.calls.filter(
      (c) => c[0] === "account.email_changed_by_support",
    );
    expect(told).toHaveLength(1);
    expect(JSON.stringify(told[0]![2])).toContain(old);
  });
});

describe("a language that is not enabled — F-283", () => {
  it("🔴 F-283: the operator's edit refuses it with the 422 the person's own edit gives", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await prisma.user.create({ data: { email: `p-${rnd()}@x.com`, locale: "fa" } });
    const res = await call("PATCH", `/admin/users/${person.id}`, admin.cookie, {
      preferredLocale: "de",
    });
    expect(res.statusCode, res.body).toBe(422);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: person.id } })).locale).toBe("fa");
  });

  it("F-283: an absent language leaves the stored one alone", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await prisma.user.create({ data: { email: `p-${rnd()}@x.com`, locale: "fa" } });
    const res = await call("PATCH", `/admin/users/${person.id}`, admin.cookie, {
      firstName: "Ali",
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: person.id } })).locale).toBe("fa");
  });

  it("🔴 F-283: a created account with a language the instance does not run is refused", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const res = await call("POST", "/admin/users", admin.cookie, {
      email: `n-${rnd()}@x.com`,
      locale: "de",
    });
    expect(res.statusCode, res.body).toBe(422);
  });

  it("🔴 F-283: a created account with no language takes the instance's default, not 'en'", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    await prisma.setting.upsert({
      where: { key: "i18n_default_locale" },
      update: { value: "fa" },
      create: {
        key: "i18n_default_locale",
        group: "i18n",
        label: "Default",
        type: "TEXT",
        value: "fa",
      },
    });
    const { bustLocaleConfig } = await import("../../../src/services/i18n/locale-settings.js");
    await bustLocaleConfig();
    const email = `n-${rnd()}@x.com`;
    const res = await call("POST", "/admin/users", admin.cookie, { email });
    expect(res.statusCode, res.body).toBe(201);
    expect((await prisma.user.findUniqueOrThrow({ where: { email } })).locale).toBe("fa");
  });
});

describe("GET /admin/users/{id} — F-284: an absorbed account points at the survivor", () => {
  it("🔴 F-284: answers 410 naming the account it was merged into", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const survivor = await prisma.user.create({ data: { email: `s-${rnd()}@x.com` } });
    const absorbed = await prisma.user.create({
      data: { email: `gone-${rnd()}@x.com`, deletedAt: new Date(), mergedIntoId: survivor.id },
    });
    const res = await call("GET", `/admin/users/${absorbed.id}`, admin.cookie);
    expect(res.statusCode, res.body).toBe(410);
    const error = res.json().error;
    expect(error.key).toBe("user.merged");
    expect(error.details).toEqual({ mergedIntoId: survivor.id });
  });

  it("F-284: an erased account that was never merged, and an unknown id, stay 404", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const erased = await prisma.user.create({
      data: { email: `e-${rnd()}@x.com`, deletedAt: new Date() },
    });
    expect((await call("GET", `/admin/users/${erased.id}`, admin.cookie)).statusCode).toBe(404);
    expect((await call("GET", "/admin/users/does-not-exist", admin.cookie)).statusCode).toBe(404);
  });
});

describe("GET /admin/users/export — F-285: the list's filters", () => {
  it("🔴 F-285: the same query answers the same set on the list and on the export", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    await prisma.user.create({
      data: { email: `old-${rnd()}@x.com`, createdAt: new Date("2020-01-01") },
    });
    const fresh = await prisma.user.create({
      data: { email: `fresh-${rnd()}@x.com`, createdAt: new Date("2026-06-01") },
    });
    const query = "createdFrom=2026-01-01&sort=email&page=1&pageSize=50";
    const list = await call("GET", `/admin/users?${query}`, admin.cookie);
    expect(list.statusCode, list.body).toBe(200);
    const exported = await call("GET", `/admin/users/export?${query}`, admin.cookie);
    expect(exported.statusCode, exported.body).toBe(200);
    const listedIds = list
      .json()
      .users.map((u: { id: string }) => u.id)
      .sort();
    const exportedIds = exported.body
      .split("\n")
      .slice(1)
      .filter(Boolean)
      .map((line: string) => line.split(",")[0]!)
      .sort();
    expect(listedIds).toContain(fresh.id);
    expect(exportedIds).toEqual(listedIds);
  });

  it("F-285: the audit row of the export names the filters it ran with", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    await call("GET", "/admin/users/export?createdFrom=2026-01-01&status=ACTIVE", admin.cookie);
    const row = await prisma.auditLog.findFirst({ where: { action: "bulk_export.taken" } });
    expect(row?.metadata).toMatchObject({
      filters: { status: "ACTIVE", createdFrom: "2026-01-01" },
    });
  });
});

describe("PATCH /admin/users/{id}/role — F-293: an unchanged role is not a change", () => {
  it("🔴 F-293: asking for the role the account already has writes no audit row", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await asUser(app);
    const res = await call("PATCH", `/admin/users/${person.id}/role`, admin.cookie, {
      role: "CUSTOMER",
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: "user.role_change" } })).toBe(0);
  });

  it("F-293: a real change is audited with the grants it kept", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await asUser(app);
    const res = await call("PATCH", `/admin/users/${person.id}/role`, admin.cookie, {
      role: "ADMIN",
      password: "Correct-Horse-Battery-9",
    });
    expect(res.statusCode, res.body).toBe(200);
    const rows = await prisma.auditLog.findMany({ where: { action: "user.role_change" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.metadata).toMatchObject({ role: "ADMIN", previousRoleKeys: [] });
  });
});
