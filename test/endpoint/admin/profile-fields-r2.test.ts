import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Round 2 of the profile fields (#6): F-281, F-286, F-287, F-290, F-291, F-292, F-586.
 *   GET    /admin/profile-fields/      → docs/endpoints/scenarios/admin-profile-fields/
 *   PATCH  /admin/profile-fields/{id}
 *   DELETE /admin/profile-fields/{id}
 *   PATCH  /admin/users/{id}
 *   PATCH  /me/profile
 *
 * The unique-value rules are guarded twice: a read (`findUserHoldingProfileValue`)
 * and the index. The races are made exact by blinding the read for a test, which
 * is how two requests that both read "free" look to the write.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const blind = vi.hoisted(() => ({ reads: false, indexFails: false }));
vi.mock("../../../src/repositories/user/profile-field.repository.js", async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import("../../../src/repositories/user/profile-field.repository.js")
    >();
  return {
    ...real,
    findUserHoldingProfileValue: (...args: Parameters<typeof real.findUserHoldingProfileValue>) =>
      blind.reads ? Promise.resolve(null) : real.findUserHoldingProfileValue(...args),
  };
});
vi.mock("../../../src/services/user/profile-fields/unique-index.js", async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import("../../../src/services/user/profile-fields/unique-index.js")
    >();
  return {
    ...real,
    createUniqueProfileIndex: (key: string) =>
      blind.indexFails
        ? Promise.reject(new Error("connection reset"))
        : real.createUniqueProfileIndex(key),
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
  blind.reads = false;
  blind.indexFails = false;
});

const rnd = () => Math.random().toString(36).slice(2, 10);

const declare = (cookie: string, body: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/admin/profile-fields",
    headers: { cookie },
    payload: { key: `k_${rnd()}`, type: "text", label: "A field", ...body },
  });

describe("GET /admin/profile-fields — F-291: the list is in the author's order", () => {
  it("🔴 F-291: sortOrder first, then key, whatever the day of creation", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await declare(admin.cookie, { key: "c_third", sortOrder: 30 });
    await declare(admin.cookie, { key: "b_first", sortOrder: 10 });
    await declare(admin.cookie, { key: "a_second", sortOrder: 20 });
    await declare(admin.cookie, { key: "a_first", sortOrder: 10 });
    const res = await app.inject({
      method: "GET",
      url: "/admin/profile-fields",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().fields.map((f: { key: string }) => f.key)).toEqual([
      "a_first",
      "b_first",
      "a_second",
      "c_third",
    ]);
  });
});

describe("DELETE /admin/profile-fields/{id} — F-292: cleared answers do not block", () => {
  it("🔴 F-292: a definition whose every answer was cleared is deleted", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const id = (await declare(admin.cookie, { key: "nickname" })).json().field.id as string;
    await prisma.user.create({ data: { email: `a-${rnd()}@x.com`, metadata: { nickname: null } } });
    await prisma.user.create({ data: { email: `b-${rnd()}@x.com`, metadata: { other: "x" } } });
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/profile-fields/${id}`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode, res.body).toBe(204);
    expect(await prisma.profileFieldDefinition.count({ where: { id } })).toBe(0);
  });

  it("F-292: one real answer still blocks it", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const id = (await declare(admin.cookie, { key: "nickname" })).json().field.id as string;
    await prisma.user.create({ data: { email: `a-${rnd()}@x.com`, metadata: { nickname: null } } });
    await prisma.user.create({ data: { email: `b-${rnd()}@x.com`, metadata: { nickname: "Bo" } } });
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/profile-fields/${id}`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("a unique profile field that was deactivated still holds its values — F-290", () => {
  async function retiredUniqueField(cookie: string) {
    const id = (
      await declare(cookie, { key: "national_id", label: "National ID", isUnique: true })
    ).json().field.id as string;
    await prisma.user.create({
      data: { email: `holder-${rnd()}@x.com`, metadata: { national_id: "AB123" } },
    });
    const off = await app.inject({
      method: "POST",
      url: `/admin/profile-fields/${id}/deactivate`,
      headers: { cookie },
    });
    expect(off.statusCode).toBe(200);
  }

  it("🔴 F-290: an operator who gives the held value is told it is taken, not 'phone in use'", async () => {
    const admin = await asAdmin(app, ["settings:manage", "users:manage"]);
    await retiredUniqueField(admin.cookie);
    const person = await prisma.user.create({ data: { email: `p-${rnd()}@x.com` } });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${person.id}`,
      headers: { cookie: admin.cookie },
      payload: { metadata: { national_id: "AB123" } },
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.key).toBe("profile_field.value_taken");
    const row = await prisma.user.findUniqueOrThrow({ where: { id: person.id } });
    expect(row.metadata).toBeNull();
  });

  it("🔴 F-290: the person is told it is taken, not given a 500", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await retiredUniqueField(admin.cookie);
    const me = await asUser(app);
    const res = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: me.cookie },
      payload: { metadata: { national_id: "AB123" } },
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.key).toBe("profile_field.value_taken");
  });
});

describe("a unique value lost in a race — F-281, F-287", () => {
  async function liveUniqueField(cookie: string) {
    await declare(cookie, { key: "national_id", label: "National ID", isUnique: true });
    await prisma.user.create({
      data: { email: `holder-${rnd()}@x.com`, metadata: { national_id: "AB123" } },
    });
    blind.reads = true;
  }

  it("🔴 F-281: the operator's edit says the profile field is taken, not the phone", async () => {
    const admin = await asAdmin(app, ["settings:manage", "users:manage"]);
    await liveUniqueField(admin.cookie);
    const person = await prisma.user.create({ data: { email: `p-${rnd()}@x.com` } });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${person.id}`,
      headers: { cookie: admin.cookie },
      payload: { metadata: { national_id: "AB123" } },
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.key).toBe("profile_field.value_taken");
  });

  it("F-281: a phone clash is still the phone", async () => {
    const admin = await asAdmin(app, ["settings:manage", "users:manage"]);
    await prisma.user.create({ data: { email: `h-${rnd()}@x.com`, phone: "+393400000099" } });
    const person = await prisma.user.create({ data: { email: `p-${rnd()}@x.com` } });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${person.id}`,
      headers: { cookie: admin.cookie },
      payload: { phone: "+393400000099" },
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.key).toBe("account.phone_in_use");
  });

  it("🔴 F-287: the person's own edit is a 409, not an uncaught 500", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await liveUniqueField(admin.cookie);
    const me = await asUser(app);
    const res = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: me.cookie },
      payload: { metadata: { national_id: "AB123" } },
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.key).toBe("profile_field.value_taken");
  });
});

describe("PATCH /admin/profile-fields/{id} — F-586: only a collision is told as one", () => {
  it("🔴 F-586: an index that fails for another reason is not 'existing values collide'", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const id = (await declare(admin.cookie, { key: "referral" })).json().field.id as string;
    blind.indexFails = true;
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/profile-fields/${id}`,
      headers: { cookie: admin.cookie },
      payload: { isUnique: true },
    });
    expect(res.statusCode, res.body).toBe(500);
    expect(res.body).not.toContain("profile_field.existing_values_collide");
  });

  it("F-586: values that really collide still are", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const id = (await declare(admin.cookie, { key: "referral" })).json().field.id as string;
    for (const n of [1, 2]) {
      await prisma.user.create({
        data: { email: `d${n}-${rnd()}@x.com`, metadata: { referral: "SAME" } },
      });
    }
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/profile-fields/${id}`,
      headers: { cookie: admin.cookie },
      payload: { isUnique: true },
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.key).toBe("profile_field.existing_values_collide");
  });
});
