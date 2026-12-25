import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { WalletListBody } from "./_fixtures.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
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
const { seedCurrency, setFeature, makeCustomer, makeAdmin } = await import("./_fixtures.js");
const { installMessageOverrides } = await import("../../../src/i18n/message-catalog.js");
const { AUTO_WALLET_TITLE } = await import("../../../src/services/wallet/wallet.service.js");

/**
 * What a wallet is called (#243). The wallet the system opens for a person was
 * served as the English literal it was stored with, to a Persian storefront as
 * well; it is now read in the reader's language, and an operator renames every
 * such wallet with one override. A wallet an operator named keeps its name.
 */
describe("GET /me/wallets/ — a wallet's title, in the reader's language", () => {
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
    await seedCurrency();
    await setFeature("wallet", true);
  });
  afterEach(() => installMessageOverrides(new Map()));

  const titles = async (cookie: string, locale: string) => {
    const res = await app.inject({
      method: "GET",
      url: "/me/wallets",
      headers: { cookie, "accept-language": locale },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as WalletListBody).wallets.map((wallet) => wallet.title);
  };

  it("S1 200 — 🔴 the wallet the system opened is called in Persian for a Persian reader, in English for an English one", async () => {
    const customer = await makeCustomer(app, "title@example.com");
    expect(await titles(customer.cookie, "fa")).toEqual(["اعتبار فروشگاهی"]);
    expect(await titles(customer.cookie, "en")).toEqual(["Store credit"]);
    // Stored as it always was: rows made before read the same way.
    const [row] = await prisma.wallet.findMany({ where: { ownerUserId: customer.id } });
    expect(row).toMatchObject({ title: AUTO_WALLET_TITLE, purpose: "store_credit" });
  });

  it("S2 200 — an operator's override of the sentence renames it", async () => {
    const customer = await makeCustomer(app, "override@example.com");
    installMessageOverrides(new Map([["en", new Map([["wallet.title.store_credit", "Credit"]])]]));
    expect(await titles(customer.cookie, "en")).toEqual(["Credit"]);
  });

  it("S3 200 — a wallet an operator opened and named keeps its name in every language", async () => {
    const admin = await makeAdmin(app);
    const customer = await makeCustomer(app, "named@example.com");
    const created = await app.inject({
      method: "POST",
      url: "/admin/wallets",
      headers: { cookie: admin.cookie },
      payload: {
        ownerUserId: customer.id,
        currencyCode: "EUR",
        title: "Gift balance",
        code: "gift-eur",
        purpose: "store_credit",
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json().wallet.title).toBe("Gift balance");
    expect(await titles(customer.cookie, "fa")).toContain("Gift balance");
  });
});
