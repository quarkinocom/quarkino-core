import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../helpers/contract.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { seedCurrency, setFeature, makeCustomer, provisionWallet } = await import("./_fixtures.js");
const { defineModule } = await import("../../../src/modules/define.js");
const { defineReceiptProvider, reportTopUpRefund } =
  await import("../../../src/modules/wallet/public/index.js");
const walletRepo = await import("../../../src/repositories/wallet/wallet.repository.js");

type ReceiptVerdict = import("../../../src/modules/wallet/public/index.js").ReceiptVerdict;
type ReceiptRequest = import("../../../src/modules/wallet/public/index.js").ReceiptRequest;
type Customer = import("./_fixtures.js").Customer;

/**
 * A top-up bought as a product at a store, and confirmed by its receipt
 * (M80 T80.5).
 *
 * ## 🔴 A client's word is not a payment
 *
 * The client says "I bought it" and sends a receipt. Nothing here believes
 * that. The receipt goes to the product's receipt provider, and what the STORE
 * says decides. So the scenarios that matter are the ones where the client is
 * wrong or lying: a receipt the store does not know (confirm S3), one for
 * another product (S5), one bought for somebody else's deposit (S6), and one
 * sent twice on two deposits (S7). Each asserts the balance, because a refusal that
 * still credited would be found only by an accountant.
 *
 * The store here is a probe module that declares a receipt provider, which is
 * how a project connects one. (The one store the wallet ships is held in
 * `test/integration/wallet-cafebazaar-store.test.ts`.)
 */

/** What the probe's store knows: a receipt, and what it says of it. */
const store = new Map<string, ReceiptVerdict>();
const asked: ReceiptRequest[] = [];
const acknowledged: ReceiptRequest[] = [];

const probeStore = defineModule({
  id: "probe_store",
  label: "Probe store",
  description: "A module that connects a store whose receipts it can verify.",
  dependsOn: ["wallet"],
  contributes: {
    strategies: [
      defineReceiptProvider({
        key: "probe_store",
        label: "The probe's store",
        verifyReceipt: (request) => {
          asked.push(request);
          if (request.receipt === "store-is-down") return Promise.reject(new Error("timeout"));
          return Promise.resolve(store.get(request.receipt) ?? { state: "unknown" });
        },
        acknowledgeReceipt: (request) => {
          acknowledged.push(request);
          if (request.receipt === "ack-fails") return Promise.reject(new Error("timeout"));
          return Promise.resolve();
        },
      }),
    ],
  },
});

const FIRST_PARTY = ["content", "wallet", "commerce", "engagement"] as const;

let app: FastifyInstance;
/** The same instance without the store's module: the product's provider is declared by nobody. */
let bare: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [...FIRST_PARTY, probeStore] });
  bare = await buildApp({ modules: [...FIRST_PARTY] });
  await Promise.all([app.ready(), bare.ready()]);
});
afterAll(async () => {
  await app?.close();
  await bare?.close();
});
beforeEach(async () => {
  await resetDatabase();
  fakeRedis.store.clear();
  vi.clearAllMocks();
  store.clear();
  asked.length = 0;
  acknowledged.length = 0;
  await seedCurrency();
  await setFeature("wallet", true);
  await setMode("products");
});

const setMode = (value: string) =>
  prisma.setting.upsert({
    where: { key: "wallet_deposit_mode" },
    update: { value },
    create: {
      key: "wallet_deposit_mode",
      group: "wallet",
      label: "What a wallet top-up may be",
      type: "SELECT",
      value,
    },
  });

const product = (over: Record<string, unknown> = {}) =>
  prisma.walletTopUpProduct.create({
    data: {
      key: "coins_100",
      // M81 T81.9: every product has a name, and a price in a currency of its own.
      title: "100 coins",
      creditMinor: 10_000,
      priceMinor: 9_900,
      currencyCode: "EUR",
      priceCurrencyCode: "EUR",
      providerKey: "probe_store",
      providerProductId: "sku.coins.100",
      enabled: true,
      ...over,
    },
  });

interface Started {
  depositId: string;
  status: string;
  amountMinor: number;
  payload: string;
  providerProductId: string;
  providerKey: string;
  productKey: string;
}

const start = (cookie: string, walletId: string, payload: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: `/me/wallets/${walletId}/deposits`,
    headers: { cookie },
    payload,
  });

const confirm = (cookie: string, walletId: string, depositId: string, receipt: string) =>
  app.inject({
    method: "POST",
    url: `/me/wallets/${walletId}/deposits/${depositId}/confirm`,
    headers: { cookie },
    payload: { receipt },
  });

const settled = async (walletId: string) =>
  (await walletRepo.getWalletSummary(walletId))?.settledMinor ?? -1;

/** A customer with a wallet and a started deposit for the product. */
async function begun(
  email: string,
): Promise<{ customer: Customer; walletId: string; deposit: Started }> {
  const customer = await makeCustomer(app, email);
  const wallet = await provisionWallet(app, customer);
  const res = await start(customer.cookie, wallet.id, { productKey: "coins_100" });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
  return { customer, walletId: wallet.id, deposit: (res.json() as { deposit: Started }).deposit };
}

/** What the store says of a receipt bought for a deposit. */
const bought = (receipt: string, deposit: Started, over: Partial<ReceiptVerdict> = {}) =>
  store.set(receipt, {
    state: "purchased",
    purchaseId: `order-${receipt}`,
    productId: "sku.coins.100",
    payload: deposit.payload,
    ...over,
  });

describe("POST /me/wallets/{id}/deposits — start a top-up of a product", () => {
  it("🔴 S12 — a product opens a PENDING deposit for the product's credit, and credits nothing yet", async () => {
    await product();
    const { walletId, deposit } = await begun("buyer@example.com");

    expect(deposit).toMatchObject({
      status: "PENDING",
      // What reaches the wallet, not what the buyer pays.
      amountMinor: 10_000,
      productKey: "coins_100",
      providerKey: "probe_store",
      providerProductId: "sku.coins.100",
    });
    expect(deposit.payload.length).toBeGreaterThanOrEqual(32);
    const row = await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } });
    expect(row).toMatchObject({
      walletId,
      amountMinor: 10_000,
      status: "PENDING",
      receiptProviderKey: "probe_store",
      payload: deposit.payload,
      receiptHash: null,
    });
    expect(await settled(walletId), "a started top-up credited before it was paid").toBe(0);
    // No payment was opened either: this one is paid at the store.
    expect(await prisma.paymentTransaction.count()).toBe(0);
  });

  it("S13 — two starts are two deposits with two payloads", async () => {
    await product();
    const { customer, walletId, deposit } = await begun("twice@example.com");
    const again = await start(customer.cookie, walletId, { productKey: "coins_100" });
    expect(again.statusCode).toBe(201);
    expect((again.json() as { deposit: Started }).deposit.payload).not.toBe(deposit.payload);
    expect(await prisma.walletDeposit.count({ where: { walletId } })).toBe(2);
  });

  it("🔴 S14 — a product switched off, unknown, or whose store nobody connects is the same 404", async () => {
    await product({ enabled: false });
    await product({ key: "orphan", providerKey: "gone_store", providerProductId: "sku.orphan" });
    const customer = await makeCustomer(app, "none@example.com");
    const wallet = await provisionWallet(app, customer);

    for (const productKey of ["coins_100", "orphan", "no_such_product"]) {
      expectError(await start(customer.cookie, wallet.id, { productKey }), 404);
    }
    expect(await prisma.walletDeposit.count()).toBe(0);
  });

  it("S15 — a product in another currency than the wallet is 422, and opens nothing", async () => {
    await product({ currencyCode: "USD" });
    const customer = await makeCustomer(app, "usd@example.com");
    const wallet = await provisionWallet(app, customer);
    expectError(await start(customer.cookie, wallet.id, { productKey: "coins_100" }), 422);
    expect(await prisma.walletDeposit.count()).toBe(0);
  });

  it("🔴 S16 — the mode decides which of the two is accepted", async () => {
    await product();
    const customer = await makeCustomer(app, "mode@example.com");
    const wallet = await provisionWallet(app, customer);

    // `products`: a free amount is refused, and no payment is opened for it.
    expectError(await start(customer.cookie, wallet.id, { amountMinor: 5_000 }), 422);
    expect(await prisma.walletDeposit.count()).toBe(0);
    expect(await prisma.paymentTransaction.count()).toBe(0);

    await setMode("free_amount");
    expectError(await start(customer.cookie, wallet.id, { productKey: "coins_100" }), 422);
    expect(await prisma.walletDeposit.count()).toBe(0);

    await setMode("both");
    expect((await start(customer.cookie, wallet.id, { productKey: "coins_100" })).statusCode).toBe(
      201,
    );
  });

  it("S17 — both an amount and a product, or neither, is 400", async () => {
    await product();
    await setMode("both");
    const customer = await makeCustomer(app, "both@example.com");
    const wallet = await provisionWallet(app, customer);
    expectError(
      await start(customer.cookie, wallet.id, { amountMinor: 1_000, productKey: "coins_100" }),
      400,
    );
    expectError(await start(customer.cookie, wallet.id, {}), 400);
    expectValidationError(
      await start(customer.cookie, wallet.id, { productKey: "Not A Key" }),
      "productKey",
    );
    expect(await prisma.walletDeposit.count()).toBe(0);
  });

  it("🔴 S18 — somebody else's wallet is 404, a frozen one 422, and neither opens a deposit", async () => {
    await product();
    const owner = await makeCustomer(app, "owner@example.com");
    const wallet = await provisionWallet(app, owner);
    const stranger = await makeCustomer(app, "stranger@example.com");

    expectError(await start(stranger.cookie, wallet.id, { productKey: "coins_100" }), 404);
    await prisma.wallet.update({ where: { id: wallet.id }, data: { status: "FROZEN" } });
    expectError(await start(owner.cookie, wallet.id, { productKey: "coins_100" }), 422);
    expect(await prisma.walletDeposit.count()).toBe(0);
  });
});

describe("POST /me/wallets/{id}/deposits/{depositId}/confirm — the store's receipt", () => {
  beforeEach(async () => {
    await product();
  });

  it("🔴 S1 — a receipt the store confirms credits the wallet once, and is acknowledged", async () => {
    const { customer, walletId, deposit } = await begun("paid@example.com");
    // Characters no id and no payload here can hold, so finding them is finding the receipt.
    const receipt = "signed/blob+1";
    bought(receipt, deposit, { purchaseId: "GPA.1111" });

    const res = await confirm(customer.cookie, walletId, deposit.depositId, receipt);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json().deposit).toMatchObject({ status: "PAID", amountMinor: 10_000 });
    expect(res.json().deposit.entryId).toBeTruthy();
    expect(res.headers["cache-control"]).toContain("no-store");

    expect(await settled(walletId)).toBe(10_000);
    const row = await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } });
    expect(row).toMatchObject({ status: "PAID", providerPurchaseId: "GPA.1111" });
    // The provider was asked about the product and the payload this deposit was opened with.
    expect(asked).toEqual([{ productId: "sku.coins.100", receipt, payload: deposit.payload }]);
    expect(acknowledged).toHaveLength(1);
    // 🔴 The receipt itself is nowhere in the row: only a hash of the purchase.
    expect(JSON.stringify(row)).not.toContain(receipt);
    expect(row.receiptHash).toMatch(/^[0-9a-f]{64}$/);
    const entry = await prisma.walletLedgerEntry.findFirstOrThrow({ where: { walletId } });
    expect(entry).toMatchObject({ direction: "CREDIT", amountMinor: 10_000, kindKey: "DEPOSIT" });
  });

  it("🔴 F-170: a product's store id edited after the deposit was opened does not strand the purchase", async () => {
    const { customer, walletId, deposit } = await begun("renamed-sku@example.com");
    expect(
      (await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } }))
        .providerProductId,
    ).toBe("sku.coins.100");
    // The operator moves the product to another store id, or takes it off the store.
    await prisma.walletTopUpProduct.update({
      where: { key: "coins_100" },
      data: { providerProductId: "sku.coins.100.v2" },
    });
    bought("r-170", deposit, { purchaseId: "GPA.170" });

    const res = await confirm(customer.cookie, walletId, deposit.depositId, "r-170");

    expect(
      res.statusCode,
      "the buyer had paid the store for the product it was sold as when they began, and was " +
        "refused because the product is called something else at the store today",
    ).toBe(200);
    expect(res.json().deposit.status).toBe("PAID");
    expect(await settled(walletId)).toBe(10_000);
    // The store was asked about the id the deposit was opened with.
    expect(asked[0]?.productId).toBe("sku.coins.100");
  });

  it("F-170: a deposit opened before the id was kept reads the product as it is now", async () => {
    const { customer, walletId, deposit } = await begun("legacy@example.com");
    await prisma.walletDeposit.update({
      where: { id: deposit.depositId },
      data: { providerProductId: null },
    });
    await prisma.walletTopUpProduct.update({
      where: { key: "coins_100" },
      data: { providerProductId: "sku.coins.100.v2" },
    });
    bought("r-170-old", deposit, { productId: "sku.coins.100.v2" });

    const res = await confirm(customer.cookie, walletId, deposit.depositId, "r-170-old");

    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(asked[0]?.productId).toBe("sku.coins.100.v2");
  });

  it("🔴 S2 — the same receipt sent again answers PAID again and credits nothing", async () => {
    const { customer, walletId, deposit } = await begun("again@example.com");
    bought("r-2", deposit);

    await confirm(customer.cookie, walletId, deposit.depositId, "r-2");
    const again = await confirm(customer.cookie, walletId, deposit.depositId, "r-2");
    // The store may by now say `consumed`: it is the same purchase.
    store.set("r-2", { ...store.get("r-2")!, state: "consumed" });
    const third = await confirm(customer.cookie, walletId, deposit.depositId, "r-2");

    expect(again.statusCode).toBe(200);
    expect(third.json().deposit.status).toBe("PAID");
    expect(await settled(walletId)).toBe(10_000);
    expect(await prisma.walletLedgerEntry.count({ where: { walletId } })).toBe(1);
  });

  it("🔴 S3 — a receipt the store does not know, or a store that cannot be asked, leaves the deposit PENDING", async () => {
    const { customer, walletId, deposit } = await begun("unknown@example.com");

    for (const receipt of ["made-up", "store-is-down"]) {
      const res = await confirm(customer.cookie, walletId, deposit.depositId, receipt);
      expect(res.statusCode).toBe(200);
      expect(res.json().deposit.status).toBe("PENDING");
    }
    expect(await settled(walletId), "credited on the client's word").toBe(0);

    // It is still open: the real receipt, when the store knows it, is honoured.
    bought("r-late", deposit);
    const late = await confirm(customer.cookie, walletId, deposit.depositId, "r-late");
    expect(late.json().deposit.status).toBe("PAID");
    expect(await settled(walletId)).toBe(10_000);
  });

  it("S4 — a purchase the store refunded closes the deposit and credits nothing", async () => {
    const { customer, walletId, deposit } = await begun("refunded@example.com");
    bought("r-4", deposit, { state: "refunded" });

    expect(
      expectError(await confirm(customer.cookie, walletId, deposit.depositId, "r-4"), 422).key,
    ).toBe("wallet.receipt_refunded");
    expect(await settled(walletId)).toBe(0);
    const row = await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } });
    expect(row.status).toBe("FAILED");
    // Closed is closed: a later receipt on it is refused.
    bought("r-4b", deposit);
    expectError(await confirm(customer.cookie, walletId, deposit.depositId, "r-4b"), 409);
    expect(await settled(walletId)).toBe(0);
  });

  it("🔴 S5 — a receipt for another product is refused", async () => {
    const { customer, walletId, deposit } = await begun("cheap@example.com");
    // A real purchase, of something cheaper.
    bought("r-5", deposit, { productId: "sku.coins.10" });

    expect(
      expectError(await confirm(customer.cookie, walletId, deposit.depositId, "r-5"), 422).key,
    ).toBe("wallet.receipt_mismatch");
    expect(await settled(walletId)).toBe(0);
    expect(acknowledged).toHaveLength(0);
  });

  it("🔴 S6 — a receipt bought for somebody else's deposit is refused", async () => {
    const victim = await begun("victim@example.com");
    const thief = await begun("thief@example.com");
    // The victim's purchase: the store hands back the VICTIM's payload.
    bought("r-6", victim.deposit);

    expectError(
      await confirm(thief.customer.cookie, thief.walletId, thief.deposit.depositId, "r-6"),
      422,
    );
    expect(await settled(thief.walletId)).toBe(0);
    // And the victim's own deposit is untouched and still theirs to confirm.
    const res = await confirm(
      victim.customer.cookie,
      victim.walletId,
      victim.deposit.depositId,
      "r-6",
    );
    expect(res.json().deposit.status).toBe("PAID");
    expect(await settled(victim.walletId)).toBe(10_000);
  });

  it("🔴 S7 — one purchase credits one deposit: the same receipt on a second deposit is 409", async () => {
    const { customer, walletId, deposit } = await begun("double@example.com");
    // A store that does not hand a payload back: only the purchase id ties it.
    bought("r-7", deposit, { payload: null });
    await confirm(customer.cookie, walletId, deposit.depositId, "r-7");

    const second = (
      (await start(customer.cookie, walletId, { productKey: "coins_100" })).json() as {
        deposit: Started;
      }
    ).deposit;
    expect(
      expectError(await confirm(customer.cookie, walletId, second.depositId, "r-7"), 409).key,
    ).toBe("wallet.receipt_already_used");
    expect(await settled(walletId), "one purchase credited twice").toBe(10_000);
    expect(
      (await prisma.walletDeposit.findUniqueOrThrow({ where: { id: second.depositId } })).status,
    ).toBe("PENDING");
  });

  it("S8 — started twice and paid once: the receipt is honoured on either deposit, and the other is closed", async () => {
    const { customer, walletId, deposit: first } = await begun("retry@example.com");
    const second = (
      (await start(customer.cookie, walletId, { productKey: "coins_100" })).json() as {
        deposit: Started;
      }
    ).deposit;
    // Paid with the FIRST deposit's payload, confirmed on the second.
    bought("r-8", first);

    const res = await confirm(customer.cookie, walletId, second.depositId, "r-8");
    expect(res.json().deposit.status).toBe("PAID");
    expect(await settled(walletId)).toBe(10_000);
    const closed = await prisma.walletDeposit.findUniqueOrThrow({ where: { id: first.depositId } });
    expect(closed).toMatchObject({ status: "SUPERSEDED", supersededById: second.depositId });
    // The closed one cannot be confirmed with it as well.
    expectError(await confirm(customer.cookie, walletId, first.depositId, "r-8"), 409);
    expect(await settled(walletId)).toBe(10_000);
  });

  it("S9 — a store that could not be told the purchase was used does not undo the credit", async () => {
    const { customer, walletId, deposit } = await begun("ack@example.com");
    bought("ack-fails", deposit);
    const res = await confirm(customer.cookie, walletId, deposit.depositId, "ack-fails");
    expect(res.json().deposit.status).toBe("PAID");
    expect(await settled(walletId)).toBe(10_000);
  });

  it("🔴 S10 — somebody else's deposit, or a deposit under another wallet, is 404 and the store is not asked", async () => {
    const owner = await begun("mine@example.com");
    const stranger = await makeCustomer(app, "other@example.com");
    const strangerWallet = await provisionWallet(app, stranger);
    bought("r-10", owner.deposit);

    expectError(
      await confirm(stranger.cookie, owner.walletId, owner.deposit.depositId, "r-10"),
      404,
    );
    expectError(
      await confirm(stranger.cookie, strangerWallet.id, owner.deposit.depositId, "r-10"),
      404,
    );
    expectError(
      await confirm(owner.customer.cookie, owner.walletId, "no-such-deposit", "r-10"),
      404,
    );
    expect(asked).toEqual([]);
    expect(await settled(owner.walletId)).toBe(0);
  });

  it("S11 — a deposit of a free amount is not confirmed with a receipt", async () => {
    const customer = await makeCustomer(app, "free@example.com");
    const wallet = await provisionWallet(app, customer);
    const deposit = await prisma.walletDeposit.create({
      data: { walletId: wallet.id, amountMinor: 5_000, currencyCode: "EUR" },
    });
    expectError(await confirm(customer.cookie, wallet.id, deposit.id, "anything"), 422);
    expect(await settled(wallet.id)).toBe(0);
  });

  it("S12 — no receipt, an empty one, a stray property and no session are refused", async () => {
    const { customer, walletId, deposit } = await begun("body@example.com");
    const url = `/me/wallets/${walletId}/deposits/${deposit.depositId}/confirm`;
    const headers = { cookie: customer.cookie };
    expectValidationError(
      await app.inject({ method: "POST", url, headers, payload: {} }),
      "receipt",
    );
    expectValidationError(
      await app.inject({ method: "POST", url, headers, payload: { receipt: "" } }),
      "receipt",
    );
    expectValidationError(
      await app.inject({ method: "POST", url, headers, payload: { receipt: "r", amountMinor: 9 } }),
    );
    expectError(await app.inject({ method: "POST", url, payload: { receipt: "r" } }), 401);
    expect(asked).toEqual([]);
  });

  it("🔴 S13 — where the store's module is gone the deposit cannot be confirmed, and stays open", async () => {
    const { customer, walletId, deposit } = await begun("gone@example.com");
    bought("r-13", deposit);
    const res = await bare.inject({
      method: "POST",
      url: `/me/wallets/${walletId}/deposits/${deposit.depositId}/confirm`,
      headers: { cookie: customer.cookie },
      payload: { receipt: "r-13" },
    });
    expectError(res, 422);
    expect(await settled(walletId)).toBe(0);
    expect(
      (await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } })).status,
    ).toBe("PENDING");
  });

  it("S14 — with the wallet feature off the route is 404", async () => {
    const { customer, walletId, deposit } = await begun("off@example.com");
    bought("r-14", deposit);
    await setFeature("wallet", false);
    expectError(await confirm(customer.cookie, walletId, deposit.depositId, "r-14"), 404);
    expect(await settled(walletId)).toBe(0);
  });
});

describe("one purchase, confirmed at the same moment", () => {
  beforeEach(async () => {
    await product();
  });

  it("🔴 twice on one deposit: one credit, and both answers name the same entry (AC2)", async () => {
    const { customer, walletId, deposit } = await begun("race@example.com");
    bought("r-race", deposit);

    const answers = await Promise.all(
      Array.from({ length: 4 }, () =>
        confirm(customer.cookie, walletId, deposit.depositId, "r-race"),
      ),
    );

    expect(answers.map((res) => res.statusCode)).toEqual([200, 200, 200, 200]);
    const entry = await prisma.walletLedgerEntry.findFirstOrThrow({ where: { walletId } });
    for (const res of answers) {
      expect(res.json().deposit).toMatchObject({ status: "PAID", entryId: entry.id });
    }
    expect(await prisma.walletLedgerEntry.count({ where: { walletId } })).toBe(1);
    expect(await settled(walletId)).toBe(10_000);
  });

  it("🔴 on two deposits: one is credited, the other refused or closed, and the money arrives once (AC5)", async () => {
    const { customer, walletId, deposit: first } = await begun("race-two@example.com");
    const second = (
      (await start(customer.cookie, walletId, { productKey: "coins_100" })).json() as {
        deposit: Started;
      }
    ).deposit;
    bought("r-two", first);

    const [onFirst, onSecond] = await Promise.all([
      confirm(customer.cookie, walletId, first.depositId, "r-two"),
      confirm(customer.cookie, walletId, second.depositId, "r-two"),
    ]);

    // Which of the two wins is the database's to say. What is not: one credit.
    expect([onFirst.statusCode, onSecond.statusCode].sort()).toEqual([200, 409]);
    expect(await prisma.walletLedgerEntry.count({ where: { walletId } })).toBe(1);
    expect(await settled(walletId), "one purchase credited twice").toBe(10_000);
    expect(await prisma.walletDeposit.count({ where: { walletId, status: "PAID" } })).toBe(1);
  });
});

describe("a refund the store reports after the credit", () => {
  beforeEach(async () => {
    await product();
  });

  async function paid(email: string, receipt: string) {
    const made = await begun(email);
    bought(receipt, made.deposit);
    await confirm(made.customer.cookie, made.walletId, made.deposit.depositId, receipt);
    vi.clearAllMocks();
    return made;
  }
  const report = (receipt: string) =>
    reportTopUpRefund({ providerKey: "probe_store", purchaseId: `order-${receipt}` });

  it("🔴 takes the credit back, once, and tells an operator", async () => {
    const { walletId, deposit } = await paid("reversed@example.com", "r-r1");

    expect(await report("r-r1")).toBe("reversed");
    expect(await report("r-r1")).toBe("already");

    expect(await settled(walletId)).toBe(0);
    const row = await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } });
    expect(row.status).toBe("REVERSED");
    expect(row.reversedMinor).toBe(row.amountMinor);
    expect(row.reversalEntryId).toBeTruthy();
    const entries = await prisma.walletLedgerEntry.findMany({
      where: { walletId },
      orderBy: { createdAt: "asc" },
    });
    expect(entries.map((entry) => [entry.direction, entry.kindKey])).toEqual([
      ["CREDIT", "DEPOSIT"],
      ["DEBIT", "DEPOSIT_REVERSAL"],
    ]);
    const told = notifyMock.notify.mock.calls.filter(([key]) => key === "wallet.top_up_reversed");
    expect(told).toHaveLength(1);
    expect(told[0]?.[1]).toMatchObject({ depositId: deposit.depositId, purchaseId: "order-r-r1" });
  });

  it("🔴 freezes the wallet when the money was already spent, takes nothing below zero, and tells an operator once", async () => {
    const { walletId, deposit } = await paid("spent@example.com", "r-r2");
    await walletRepo.appendEntry({
      walletId,
      direction: "DEBIT",
      amountMinor: 6_000,
      kind: "ADMIN_ADJUST",
      reason: "spent",
    });

    expect(await report("r-r2")).toBe("frozen");
    expect(await report("r-r2")).toBe("already");

    expect(await settled(walletId)).toBe(4_000);
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } })).status).toBe(
      "FROZEN",
    );
    const row = await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } });
    expect(row).toMatchObject({ status: "PAID", reversalEntryId: null });
    expect(row.refundReportedAt).toBeInstanceOf(Date);
    expect(await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } })).toMatchObject({
      frozenById: null,
      frozenDepositId: deposit.depositId,
    });
    const told = notifyMock.notify.mock.calls.filter(
      ([key]) => key === "wallet.top_up_refund_uncovered",
    );
    expect(told).toHaveLength(1);
  });

  it("answers `unknown` for a purchase no paid top-up carries", async () => {
    const { walletId } = await paid("known@example.com", "r-r3");
    expect(await report("never-bought")).toBe("unknown");
    expect(await reportTopUpRefund({ providerKey: "other_store", purchaseId: "order-r-r3" })).toBe(
      "unknown",
    );
    expect(await settled(walletId)).toBe(10_000);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });
});

describe("GET /wallet/top-up-products — what a top-up can be bought as", () => {
  const list = (instance: FastifyInstance = app) =>
    instance.inject({ method: "GET", url: "/wallet/top-up-products" });

  it("S1 — lists the products switched on, in the operator's order, with the mode, to anybody", async () => {
    await product({ sortOrder: 2 });
    await product({ key: "coins_10", sortOrder: 1, providerProductId: "sku.coins.10" });
    await product({ key: "hidden", enabled: false, providerProductId: "sku.hidden" });

    const res = await list();
    expect(res.statusCode).toBe(200);
    const body = res.json() as { mode: string; products: { key: string }[] };
    expect(body.mode).toBe("products");
    expect(body.products.map((row) => row.key)).toEqual(["coins_10", "coins_100"]);
    expect(body.products[1]).toEqual({
      key: "coins_100",
      // M81 T81.9: the name, the price's own currency, and how it is sold.
      title: "100 coins",
      description: null,
      creditMinor: 10_000,
      priceMinor: 9_900,
      currencyCode: "EUR",
      priceCurrencyCode: "EUR",
      sales: {
        receipt: { providerKey: "probe_store", providerProductId: "sku.coins.100" },
        payment: false,
      },
      providerKey: "probe_store",
      providerProductId: "sku.coins.100",
    });
  });

  it("🔴 S2 — a product whose store nobody connects is not on sale", async () => {
    await product();
    expect((await list(bare)).json()).toEqual({ mode: "products", products: [] });
  });

  it("S3 — in `free_amount` mode nothing is listed, whatever is switched on", async () => {
    await product();
    await setMode("free_amount");
    expect((await list()).json()).toEqual({ mode: "free_amount", products: [] });
    // A value nobody defined is the default, not a third behaviour.
    await setMode("anything");
    expect((await list()).json().mode).toBe("free_amount");
  });

  it("S4 — with the wallet feature off the list is 404", async () => {
    await setFeature("wallet", false);
    expectError(await list(), 404);
  });
});
