import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Storefront keys, and a public request that says which shop it is for (#1106).
 *
 * The three admin endpoints are an organisation's own: list, issue, revoke,
 * each behind `assertMayAdministerOrganization`. The resolver is what the keys
 * are for: `x-storefront-key` on a public request resolves to the key's
 * organisation, an unknown or revoked key is refused rather than defaulted, and
 * no key at all is exactly today's behaviour.
 *
 * The Redis double is wired in because the resolution is cached, and a revoke
 * that did not bust the cache would pass every test run against a cache that
 * is always empty.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { generateStorefrontKey } =
  await import("../../../src/services/organization/storefront-key.service.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  fakeRedis.store.clear();
  vi.clearAllMocks();
});

const unique = () => Math.random().toString(36).slice(2, 10);

async function role(capabilities: readonly string[], level = 30): Promise<string> {
  const created = await prisma.role.create({
    data: { key: `r_${unique()}`, name: "Role", level },
  });
  await prisma.roleCapability.createMany({
    data: capabilities.map((capability) => ({ roleId: created.id, capability })),
  });
  return created.id;
}

async function account() {
  const user = await prisma.user.create({ data: { email: `p-${unique()}@x.com`, role: "ADMIN" } });
  await invalidateUser(user.id);
  return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

const organization = (over: Record<string, unknown> = {}) =>
  prisma.organization.create({ data: { key: `o-${unique()}`, name: "Org", ...over } });

/** A platform administrator: acting at root, which carries every organisation. */
async function platform() {
  const user = await account();
  await prisma.roleAssignment.create({
    data: { userId: user.id, roleId: await role(["organizations:manage"], 80) },
  });
  await invalidateUser(user.id);
  return user;
}

/** An organisation's own administrator, bounded to it. */
async function adminOf(organizationId: string) {
  const user = await account();
  const roleId = await role(["organizations:manage"]);
  await prisma.membership.create({ data: { userId: user.id, organizationId, roleId } });
  await invalidateUser(user.id);
  return user;
}

const url = (organizationId: string) => `/admin/organizations/${organizationId}/storefront-keys`;

async function issue(cookie: string, organizationId: string, label = "main site", orgKey?: string) {
  return app.inject({
    method: "POST",
    url: url(organizationId),
    headers: { cookie, ...(orgKey ? { "x-organization": orgKey } : {}) },
    payload: { label },
  });
}

/** A live key for an organisation, written directly: the resolver tests are not about issuing. */
async function keyFor(organizationId: string, over: Record<string, unknown> = {}) {
  return prisma.storefrontKey.create({
    data: {
      organizationId,
      key: generateStorefrontKey(),
      label: "fixture",
      ...over,
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
describe("POST /admin/organizations/{id}/storefront-keys", () => {
  it("S1 201 · round-trip — a random key is issued to the organisation in the path, and audited", async () => {
    const admin = await platform();
    const shop = await organization();

    const res = await issue(admin.cookie, shop.id, "  main site  ");
    expect(res.statusCode, res.body).toBe(201);
    const { storefrontKey } = res.json();
    expect(storefrontKey).toMatchObject({ label: "main site", status: "ACTIVE", revokedAt: null });
    expect(storefrontKey.key).toMatch(/^sf_[A-Za-z0-9_-]{24}$/);

    await expectPersisted(
      "storefrontKey",
      { id: storefrontKey.id },
      { organizationId: shop.id, key: storefrontKey.key, revokedAt: null },
    );
    const audit = await prisma.auditLog.findFirst({ where: { action: "storefront_key.create" } });
    expect(audit).toMatchObject({ actorId: admin.id, targetId: shop.id });
  });

  it("S2 400 — an empty label is refused, and nothing is written", async () => {
    const admin = await platform();
    const shop = await organization();
    const res = await issue(admin.cookie, shop.id, "");
    expect(res.statusCode).toBe(400);
    expect(await prisma.storefrontKey.count()).toBe(0);
  });

  it("S3 🔒 404 — an organisation's admin cannot issue a key to another organisation", async () => {
    // 404, not 403: `assertMayAdministerOrganization` answers an organisation
    // the caller does not act in exactly as one that does not exist.
    const mine = await organization();
    const theirs = await organization();
    const admin = await adminOf(mine.id);
    const res = await issue(admin.cookie, theirs.id, "mine now", mine.key);
    expect(res.statusCode).toBe(404);
    expect(await prisma.storefrontKey.count()).toBe(0);
  });

  it("S4 201 — the same admin issues one to their own organisation", async () => {
    const mine = await organization();
    const admin = await adminOf(mine.id);
    const res = await issue(admin.cookie, mine.id, "own shop", mine.key);
    expect(res.statusCode, res.body).toBe(201);
    await expectPersisted(
      "storefrontKey",
      { id: res.json().storefrontKey.id },
      { organizationId: mine.id },
    );
  });

  it("S5 401 — unauthenticated, and nothing is written", async () => {
    const shop = await organization();
    const res = await app.inject({ method: "POST", url: url(shop.id), payload: { label: "x" } });
    expect(res.statusCode).toBe(401);
    expect(await prisma.storefrontKey.count()).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/organizations/{id}/storefront-keys", () => {
  it("S1 200 · ownership — the organisation in the path and no other, in `total` as well as the rows", async () => {
    const admin = await platform();
    const a = await organization();
    const b = await organization();
    const mine = await keyFor(a.id);
    await keyFor(b.id);

    const res = await app.inject({
      method: "GET",
      url: url(a.id),
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.storefrontKeys.map((row: { id: string }) => row.id)).toEqual([mine.id]);
    expect(body.total).toBe(1);
    // Public by design: the key is on the list, not only on the create answer.
    expect(body.storefrontKeys[0].key).toBe(mine.key);
  });

  it("S2 400 — a page size beyond the maximum is refused, not clamped", async () => {
    const admin = await platform();
    const shop = await organization();
    const res = await app.inject({
      method: "GET",
      url: `${url(shop.id)}?pageSize=100000`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(400);
  });

  it("S3 401 — unauthenticated", async () => {
    const shop = await organization();
    const res = await app.inject({ method: "GET", url: url(shop.id) });
    expect(res.statusCode).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("DELETE /admin/organizations/{id}/storefront-keys/{keyId}", () => {
  it("S1 200 · round-trip — the key is revoked, audited, and kept as history", async () => {
    const admin = await platform();
    const shop = await organization();
    const key = await keyFor(shop.id);

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${shop.id}/storefront-keys/${key.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().storefrontKey).toMatchObject({ id: key.id, status: "REVOKED" });
    const row = await prisma.storefrontKey.findUniqueOrThrow({ where: { id: key.id } });
    expect(row.revokedAt).not.toBeNull();
    const audit = await prisma.auditLog.findFirst({ where: { action: "storefront_key.revoke" } });
    expect(audit).toMatchObject({ actorId: admin.id, targetId: shop.id });
  });

  it("S2 200 — revoking a revoked key returns it as it stands, and keeps the first moment", async () => {
    const admin = await platform();
    const shop = await organization();
    const revokedAt = new Date("2026-01-01T00:00:00.000Z");
    const key = await keyFor(shop.id, { revokedAt });
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${shop.id}/storefront-keys/${key.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().storefrontKey.revokedAt).toBe(revokedAt.toISOString());
  });

  it("🔴 F-310: revoking a revoked key writes no second audit row", async () => {
    const admin = await platform();
    const shop = await organization();
    const key = await keyFor(shop.id);
    const revoke = () =>
      app.inject({
        method: "DELETE",
        url: `/admin/organizations/${shop.id}/storefront-keys/${key.id}`,
        headers: { cookie: admin.cookie },
      });
    expect((await revoke()).statusCode).toBe(200);
    expect((await revoke()).statusCode).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: "storefront_key.revoke" } })).toBe(1);
  });

  it("S3 🔒 404 — the caller's own organisation in the path, another's key in the second segment", async () => {
    const mine = await organization();
    const theirs = await organization();
    const admin = await adminOf(mine.id);
    const key = await keyFor(theirs.id);
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${mine.id}/storefront-keys/${key.id}`,
      headers: { cookie: admin.cookie, "x-organization": mine.key },
    });
    expect(res.statusCode).toBe(404);
    const row = await prisma.storefrontKey.findUniqueOrThrow({ where: { id: key.id } });
    expect(row.revokedAt).toBeNull();
  });

  it("S4 401 — unauthenticated, and nothing is revoked", async () => {
    const shop = await organization();
    const key = await keyFor(shop.id);
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${shop.id}/storefront-keys/${key.id}`,
    });
    expect(res.statusCode).toBe(401);
    expect(
      (await prisma.storefrontKey.findUniqueOrThrow({ where: { id: key.id } })).revokedAt,
    ).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("x-storefront-key — a public request resolves its organisation (#1106)", () => {
  const cart = (headers: Record<string, string> = {}) =>
    app.inject({ method: "GET", url: "/cart", headers });

  const cartCookie = (res: Awaited<ReturnType<typeof cart>>) =>
    res.cookies.find((cookie) => cookie.name.startsWith("cart_token"));

  it("AC3 — no key is today's behaviour: the cart is root's, under `cart_token`", async () => {
    const res = await cart();
    expect(res.statusCode, res.body).toBe(200);
    expect(cartCookie(res)?.name).toBe("cart_token");
    const row = await prisma.cart.findFirstOrThrow({ where: { token: cartCookie(res)!.value } });
    expect(row.organizationId).toBe(ROOT_ORGANIZATION_ID);
  });

  it("AC2 + AC6 — a live key's cart belongs to that organisation, under its own cookie", async () => {
    const shop = await organization();
    const key = await keyFor(shop.id);
    const res = await cart({ "x-storefront-key": key.key });
    expect(res.statusCode, res.body).toBe(200);
    expect(cartCookie(res)?.name).toBe(`cart_token-${shop.key}`);
    const row = await prisma.cart.findFirstOrThrow({ where: { token: cartCookie(res)!.value } });
    expect(row.organizationId).toBe(shop.id);
  });

  it("AC6 — one person, two storefronts: two baskets, one per organisation", async () => {
    const shop = await organization();
    const key = await keyFor(shop.id);
    const buyer = await prisma.user.create({ data: { email: `b-${unique()}@x.com` } });
    const cookie = `access_token=${app.jwt.sign({ userId: buyer.id })}`;

    expect((await cart({ cookie })).statusCode).toBe(200);
    expect((await cart({ cookie, "x-storefront-key": key.key })).statusCode).toBe(200);

    const carts = await prisma.cart.findMany({
      where: { userId: buyer.id },
      select: { organizationId: true },
      orderBy: { createdAt: "asc" },
    });
    expect(carts.map((row) => row.organizationId).sort()).toEqual(
      [ROOT_ORGANIZATION_ID, shop.id].sort(),
    );
  });

  it("AC6 — a guest token from one shop is not a cart on another", async () => {
    const a = await organization();
    const b = await organization();
    const keyA = await keyFor(a.id);
    const keyB = await keyFor(b.id);
    const first = await cart({ "x-storefront-key": keyA.key });
    const token = cartCookie(first)!.value;

    // The same token presented under B's cookie name: B has no such cart.
    const second = await cart({
      "x-storefront-key": keyB.key,
      cookie: `cart_token-${b.key}=${token}`,
    });
    expect(second.statusCode).toBe(200);
    expect(cartCookie(second)?.value).not.toBe(token);
    const rows = await prisma.cart.findMany({ select: { organizationId: true } });
    expect(rows.map((row) => row.organizationId).sort()).toEqual([a.id, b.id].sort());
  });

  it("🔒 AC4 — an unknown, a malformed and a revoked key get one answer, and no cart is made", async () => {
    const shop = await organization();
    const revoked = await keyFor(shop.id, { revokedAt: new Date() });
    const answers = [];
    for (const sent of [`sf_${"x".repeat(24)}`, "not-a-key", revoked.key]) {
      const res = await cart({ "x-storefront-key": sent });
      answers.push([res.statusCode, res.json().error.code]);
    }
    expect(answers).toEqual([
      [400, "BAD_REQUEST"],
      [400, "BAD_REQUEST"],
      [400, "BAD_REQUEST"],
    ]);
    expect(await prisma.cart.count()).toBe(0);
  });

  it("🔒 AC4 — a key whose organisation is suspended is refused as an unknown one", async () => {
    const shop = await organization({ status: "SUSPENDED" });
    const key = await keyFor(shop.id);
    const res = await cart({ "x-storefront-key": key.key });
    expect(res.statusCode).toBe(400);
    expect(await prisma.cart.count()).toBe(0);
  });

  it("AC8 — revoking a key refuses it on the very next request, although it was cached", async () => {
    const admin = await platform();
    const shop = await organization();
    const key = await keyFor(shop.id);

    expect((await cart({ "x-storefront-key": key.key })).statusCode).toBe(200);
    // The resolution is in the cache now; a revoke that forgot it would keep
    // this storefront working for the TTL.
    expect([...fakeRedis.store.keys()]).toContain(`storefront:v1:${key.key}`);

    const revoke = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${shop.id}/storefront-keys/${key.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(revoke.statusCode).toBe(200);
    expect((await cart({ "x-storefront-key": key.key })).statusCode).toBe(400);
  });

  it("AC8 — a cached key is served from the cache, not looked up per request", async () => {
    const shop = await organization();
    const key = await keyFor(shop.id);
    const lookups = vi.spyOn(prisma.storefrontKey, "findUnique");
    await cart({ "x-storefront-key": key.key });
    await cart({ "x-storefront-key": key.key });
    await cart({ "x-storefront-key": key.key });
    expect(lookups).toHaveBeenCalledTimes(1);
    lookups.mockRestore();
  });

  it("AC8 — suspending the organisation stops its storefronts on the next request", async () => {
    const admin = await platform();
    const shop = await organization();
    const key = await keyFor(shop.id);
    expect((await cart({ "x-storefront-key": key.key })).statusCode).toBe(200);

    const suspend = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${shop.id}`,
      headers: { cookie: admin.cookie },
      payload: { status: "SUSPENDED" },
    });
    expect(suspend.statusCode, suspend.body).toBe(200);
    expect((await cart({ "x-storefront-key": key.key })).statusCode).toBe(400);
  });

  it("🔒 AC5 — an admin or account route ignores the key, even a wrong one", async () => {
    const admin = await platform();
    const shop = await organization();
    const bogus = { "x-storefront-key": "not-a-key" };

    const back = await app.inject({
      method: "GET",
      url: url(shop.id),
      headers: { cookie: admin.cookie, ...bogus },
    });
    expect(back.statusCode, back.body).toBe(200);

    const me = await app.inject({
      method: "GET",
      url: "/me/organizations",
      headers: { cookie: admin.cookie, ...bogus },
    });
    expect(me.statusCode, me.body).toBe(200);
  });

  it("a public answer varies on the key, so a shared cache keys on it; an admin answer does not", async () => {
    const admin = await platform();
    const shop = await organization();
    const pub = await cart();
    expect(String(pub.headers.vary)).toMatch(/X-Storefront-Key/i);
    const back = await app.inject({
      method: "GET",
      url: url(shop.id),
      headers: { cookie: admin.cookie },
    });
    expect(String(back.headers.vary ?? "")).not.toMatch(/X-Storefront-Key/i);
  });
});
