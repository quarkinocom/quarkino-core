import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.17 — the wallet surface: the feature gate, auto-provisioning on read,
 * the customer's /me/wallets, and the audited admin adjust. Proves the module
 * appears only when its feature is on, that a user is never left without a
 * wallet, and that store credit can be minted only by staff with a reason.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");

describe("wallet surface (T29.17)", () => {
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
    fakeRedis.store.clear();
    vi.clearAllMocks();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
  });

  async function enableWallet() {
    await prisma.featureFlag.create({ data: { key: "wallet", enabled: true } });
    await bustFeatureStatesCache();
  }

  async function makeCustomer(email = "cust@x.com") {
    const user = await prisma.user.create({ data: { email } });
    return { user, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
  }

  async function makeAdmin() {
    const user = await prisma.user.create({
      data: { email: "root@x.com", role: "ADMIN" },
    });
    await giveSystemRole(user.id, "super_admin");
    return { user, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
  }

  it("auto-provisions the default wallet on first read (AC: no user without a wallet)", async () => {
    await enableWallet();
    const { cookie } = await makeCustomer();
    const res = await app.inject({ method: "GET", url: "/me/wallets", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const wallets = res.json().wallets;
    expect(wallets).toHaveLength(1);
    expect(wallets[0]).toMatchObject({
      currencyCode: "EUR",
      isDefault: true,
      availableMinor: 0,
      balanceMinor: 0,
    });
  });

  it("404s the whole surface when the feature is off (AC9)", async () => {
    const { cookie } = await makeCustomer();
    const res = await app.inject({ method: "GET", url: "/me/wallets", headers: { cookie } });
    expect(res.statusCode).toBe(404);
    expect(await prisma.wallet.count()).toBe(0); // nothing provisioned while off
  });

  it("an admin credits a wallet with a reason; the customer then sees it", async () => {
    await enableWallet();
    const { cookie: custCookie, user } = await makeCustomer();
    // Provision by reading first.
    await app.inject({ method: "GET", url: "/me/wallets", headers: { cookie: custCookie } });
    const wallet = await prisma.wallet.findFirstOrThrow({ where: { ownerUserId: user.id } });

    const { cookie: adminCookie } = await makeAdmin();
    const credited = await app.inject({
      method: "POST",
      url: `/admin/wallets/${wallet.id}/adjust`,
      headers: { cookie: adminCookie },
      payload: { direction: "CREDIT", amountMinor: 5000, reason: "goodwill gesture" },
    });
    expect(credited.statusCode).toBe(200);
    expect(credited.json().wallet.balanceMinor).toBe(5000);

    // The customer sees the credit and its history entry.
    const detail = await app.inject({
      method: "GET",
      url: `/me/wallets/${wallet.id}`,
      headers: { cookie: custCookie },
    });
    expect(detail.json().wallet.availableMinor).toBe(5000);
    expect(detail.json().entries[0]).toMatchObject({ direction: "CREDIT", amountMinor: 5000 });

    // The adjustment was audited.
    expect(await prisma.auditLog.count({ where: { action: "wallet.adjust" } })).toBe(1);
  });

  it("rejects an adjust with no reason and never lets a customer adjust (403)", async () => {
    await enableWallet();
    const { cookie: custCookie, user } = await makeCustomer();
    await app.inject({ method: "GET", url: "/me/wallets", headers: { cookie: custCookie } });
    const wallet = await prisma.wallet.findFirstOrThrow({ where: { ownerUserId: user.id } });

    // An empty reason fails schema validation; a whitespace-only reason passes
    // the schema but the service still refuses it — both leave the wallet at 0.
    const { cookie: adminCookie } = await makeAdmin();
    const noReason = await app.inject({
      method: "POST",
      url: `/admin/wallets/${wallet.id}/adjust`,
      headers: { cookie: adminCookie },
      payload: { direction: "CREDIT", amountMinor: 1000, reason: "" },
    });
    expect(noReason.statusCode).toBe(400);
    const blankReason = await app.inject({
      method: "POST",
      url: `/admin/wallets/${wallet.id}/adjust`,
      headers: { cookie: adminCookie },
      payload: { direction: "CREDIT", amountMinor: 1000, reason: "   " },
    });
    expect(blankReason.statusCode).toBe(400);

    // A customer can never reach the adjust path.
    const asCustomer = await app.inject({
      method: "POST",
      url: `/admin/wallets/${wallet.id}/adjust`,
      headers: { cookie: custCookie },
      payload: { direction: "CREDIT", amountMinor: 1000, reason: "self credit" },
    });
    expect(asCustomer.statusCode).toBe(403);
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balanceMinor).toBe(
      0,
    );
  });

  it("a debit beyond the balance is refused (409), balance stays non-negative", async () => {
    await enableWallet();
    const { cookie: custCookie, user } = await makeCustomer();
    await app.inject({ method: "GET", url: "/me/wallets", headers: { cookie: custCookie } });
    const wallet = await prisma.wallet.findFirstOrThrow({ where: { ownerUserId: user.id } });
    const { cookie: adminCookie } = await makeAdmin();
    const res = await app.inject({
      method: "POST",
      url: `/admin/wallets/${wallet.id}/adjust`,
      headers: { cookie: adminCookie },
      payload: { direction: "DEBIT", amountMinor: 100, reason: "overdraw attempt" },
    });
    expect(res.statusCode).toBe(409);
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balanceMinor).toBe(
      0,
    );
  });
});
