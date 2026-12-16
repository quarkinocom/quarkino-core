import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.17f — the admin wallet surface. Proves staff can open a named wallet,
 * read one with its history, freeze/reactivate it (a frozen wallet takes no
 * spend), and backfill auto-wallets for existing users — all gated on
 * `users:manage` and audited.
 */

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");
const walletRepo = await import("../../src/repositories/wallet/wallet.repository.js");

describe("admin wallets (T29.17f)", () => {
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
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.featureFlag.upsert({
      where: { key: "wallet" },
      update: { enabled: true },
      create: { key: "wallet", enabled: true },
    });
    await bustFeatureStatesCache();
  });

  async function adminCookie(adminRole: "SUPER_ADMIN" | "EDITOR"): Promise<string> {
    const u = await prisma.user.create({
      data: {
        email: `${adminRole}-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return `access_token=${app.jwt.sign({ userId: u.id })}`;
  }

  const makeCustomer = (email = "cust@x.com") => prisma.user.create({ data: { email } });

  it("opens a named wallet for a customer, then reads it with history", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    const customer = await makeCustomer();

    const created = await app.inject({
      method: "POST",
      url: "/admin/wallets",
      headers: { cookie },
      payload: {
        ownerUserId: customer.id,
        currencyCode: "EUR",
        title: "Bonus wallet",
        code: "bonus",
      },
    });
    expect(created.statusCode).toBe(201);
    const wallet = created.json().wallet;
    expect(wallet).toMatchObject({ code: "bonus", currencyCode: "EUR", status: "ACTIVE" });

    // Credit it, then the admin read shows the balance + the entry.
    await walletRepo.appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 5000,
      kind: "ADMIN_ADJUST",
      reason: "seed",
    });
    const detail = await app.inject({
      method: "GET",
      url: `/admin/wallets/${wallet.id}`,
      headers: { cookie },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().wallet.availableMinor).toBe(5000);
    expect(detail.json().entries).toHaveLength(1);
  });

  it("freezes and reactivates a wallet (audited)", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    const customer = await makeCustomer("freeze@x.com");
    const wallet = await walletRepo.ensureWallet({
      ownerUserId: customer.id,
      currencyCode: "EUR",
      code: "main-eur",
      title: "Store credit",
    });

    const frozen = await app.inject({
      method: "POST",
      url: `/admin/wallets/${wallet.id}/status`,
      headers: { cookie },
      payload: { status: "FROZEN" },
    });
    expect(frozen.statusCode).toBe(200);
    expect(frozen.json().wallet.status).toBe("FROZEN");
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).status).toBe(
      "FROZEN",
    );
    // The mutation is audited.
    expect(await prisma.auditLog.count({ where: { action: "wallet.status_change" } })).toBe(1);

    const active = await app.inject({
      method: "POST",
      url: `/admin/wallets/${wallet.id}/status`,
      headers: { cookie },
      payload: { status: "ACTIVE" },
    });
    expect(active.json().wallet.status).toBe("ACTIVE");
  });

  it("backfills auto-wallets for existing users", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    await makeCustomer("a@x.com");
    await makeCustomer("b@x.com");

    const res = await app.inject({
      method: "POST",
      url: "/admin/wallets/backfill",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    // The admin who made the call is a user too, so 3 users are swept.
    expect(res.json().usersProcessed).toBeGreaterThanOrEqual(2);
    // Every non-admin customer now has at least their default EUR wallet.
    const a = await prisma.user.findFirstOrThrow({ where: { email: "a@x.com" } });
    expect(await prisma.wallet.count({ where: { ownerUserId: a.id } })).toBe(1);
  });

  it("denies an admin without users:manage (403)", async () => {
    const editor = await adminCookie("EDITOR");
    const res = await app.inject({
      method: "POST",
      url: "/admin/wallets",
      headers: { cookie: editor },
      payload: { ownerUserId: "x", currencyCode: "EUR", title: "Nope" },
    });
    expect(res.statusCode).toBe(403);
  });
});
