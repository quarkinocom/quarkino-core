import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { seedCurrency, setFeature, makeCustomer, makeAdmin, provisionWallet } =
  await import("../endpoint/wallet/_fixtures.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { logger } = await import("../../src/lib/logger.js");
const walletRepo = await import("../../src/repositories/wallet/wallet.repository.js");
const {
  CAFEBAZAAR_API_BASE,
  CAFEBAZAAR_API_SECRET_KEY,
  CAFEBAZAAR_PACKAGE_NAME_KEY,
  CAFEBAZAAR_PROVIDER_KEY,
} = await import("../../src/services/wallet/stores/cafebazaar.receipt-provider.js");
const { recheckTopUpRefunds, TOP_UP_REFUND_RECHECK_WINDOW_MS } =
  await import("../../src/services/wallet/top-up-refund-recheck.service.js");

/**
 * A wallet top-up bought in Cafe Bazaar (M80 T80.13), through the whole path:
 * the settings an operator saves, the real receipt provider, and a double of
 * `fetch` that answers what the store's documentation records. No test here
 * reaches the network.
 *
 * The scenarios that matter are the ones where nothing may be credited: a store
 * that is not connected, a token it does not know, a purchase of another app's
 * package, a refunded purchase, a refused key, a store that is down. Each
 * asserts the balance.
 */

const PACKAGE = "com.example.app";
const SKU = "coins_100";
const API_SECRET = "pishkhan-key-that-must-reach-no-log";
const TOKEN = "purchase-token-that-must-reach-no-log";

// The store's own answers, as its documentation gives them.
const PURCHASED = (developerPayload: string) => ({
  consumptionState: 1,
  purchaseState: 0,
  kind: "androidpublisher#inappPurchase",
  developerPayload,
  purchaseTime: 1414181378566,
});
const NOT_FOUND = { error: "not_found", error_description: "The requested purchase is not found!" };
const WRONG_PACKAGE = { error: "invalid_value", error_description: "Package name is invalid" };
const ALREADY_CONSUMED = {
  error: "already_consumed",
  error_description: "The purchase has already been consumed.",
};

let app: FastifyInstance;
let fetchMock: ReturnType<typeof vi.fn>;
const logged: unknown[][] = [];

/** Answer by the kind of call, so a test states only what the store says. */
function storeAnswers(answers: {
  validate?: () => { status: number; body?: unknown } | Promise<never>;
  consume?: () => { status: number; body?: unknown };
}) {
  fetchMock.mockImplementation(async (url: string) => {
    const kind = String(url).includes("/consume/") ? "consume" : "validate";
    const answer = await (answers[kind] ?? (() => ({ status: 200, body: {} })))();
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => answer.body ?? {},
    };
  });
}

const callsTo = (part: string) =>
  fetchMock.mock.calls.filter(([url]) => String(url).includes(part)) as [string, RequestInit][];

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app?.close());

beforeEach(async () => {
  await resetDatabase();
  fakeRedis.store.clear();
  vi.clearAllMocks();
  await seedCurrency();
  await setFeature("wallet", true);
  await setting("wallet_deposit_mode", "products");
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  logged.length = 0;
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(logger, level).mockImplementation(((...args: unknown[]) => {
      logged.push(args);
    }) as never);
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const setting = (key: string, value: string) =>
  prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: "wallet", label: key, type: "TEXT", value },
  });

/** The store connected, the way the settings form stores it: the key encrypted. */
async function connect() {
  await setting(CAFEBAZAAR_PACKAGE_NAME_KEY, PACKAGE);
  await setting(CAFEBAZAAR_API_SECRET_KEY, encryptSecret(API_SECRET));
}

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
      providerKey: CAFEBAZAAR_PROVIDER_KEY,
      providerProductId: SKU,
      enabled: true,
      ...over,
    },
  });

const settled = async (walletId: string) =>
  (await walletRepo.getWalletSummary(walletId))?.settledMinor ?? -1;

interface Begun {
  cookie: string;
  walletId: string;
  depositId: string;
  payload: string;
}

async function begun(email: string): Promise<Begun> {
  const customer = await makeCustomer(app, email);
  const wallet = await provisionWallet(app, customer);
  const res = await app.inject({
    method: "POST",
    url: `/me/wallets/${wallet.id}/deposits`,
    headers: { cookie: customer.cookie },
    payload: { productKey: "coins_100" },
  });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
  const { deposit } = res.json() as { deposit: { depositId: string; payload: string } };
  return { cookie: customer.cookie, walletId: wallet.id, ...deposit };
}

const confirm = (made: Begun, receipt = TOKEN) =>
  app.inject({
    method: "POST",
    url: `/me/wallets/${made.walletId}/deposits/${made.depositId}/confirm`,
    headers: { cookie: made.cookie },
    payload: { receipt },
  });

const depositRow = (id: string) => prisma.walletDeposit.findUniqueOrThrow({ where: { id } });

describe("a store that is not connected sells nothing (AC3)", () => {
  it("is declared in every instance, and ready only once both settings are saved", async () => {
    const admin = await makeAdmin(app);
    await product({ enabled: false });
    const read = async () =>
      (
        (
          await app.inject({
            method: "GET",
            url: "/admin/wallet/top-up-products/coins_100",
            headers: { cookie: admin.cookie },
          })
        ).json() as { providerAvailable: boolean }
      ).providerAvailable;

    expect(await read()).toBe(false);
    await setting(CAFEBAZAAR_PACKAGE_NAME_KEY, PACKAGE);
    expect(await read(), "a package name with no key is not a connection").toBe(false);
    await setting(CAFEBAZAAR_API_SECRET_KEY, encryptSecret(API_SECRET));
    expect(await read()).toBe(true);
    await setting(CAFEBAZAAR_PACKAGE_NAME_KEY, "not a package");
    expect(await read(), "a name the store could not have issued").toBe(false);
  });

  it("🔴 cannot be switched on, is listed to nobody, and no deposit starts with it", async () => {
    const admin = await makeAdmin(app);
    await product({ enabled: false });
    const on = await app.inject({
      method: "PATCH",
      url: "/admin/wallet/top-up-products/coins_100",
      headers: { cookie: admin.cookie },
      payload: { enabled: true },
    });
    expect(on.statusCode, on.body.slice(0, 200)).toBe(422);
    expect((await prisma.walletTopUpProduct.findFirstOrThrow()).enabled).toBe(false);

    // And one that was on sale when the key was taken out is on sale no longer.
    await prisma.walletTopUpProduct.updateMany({ data: { enabled: true } });
    const listed = await app.inject({ method: "GET", url: "/wallet/top-up-products" });
    expect((listed.json() as { products: unknown[] }).products).toEqual([]);

    const customer = await makeCustomer(app, "nobody@example.com");
    const wallet = await provisionWallet(app, customer);
    const start = await app.inject({
      method: "POST",
      url: `/me/wallets/${wallet.id}/deposits`,
      headers: { cookie: customer.cookie },
      payload: { productKey: "coins_100" },
    });
    expect(start.statusCode).toBe(404);
    expect(await prisma.walletDeposit.count()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("🔴 a deposit opened before the key was taken out credits nothing, and the store is not asked", async () => {
    await connect();
    await product();
    const made = await begun("left@example.com");
    await setting(CAFEBAZAAR_API_SECRET_KEY, "");

    const res = await confirm(made);
    expect(res.statusCode).toBe(200);
    expect((await depositRow(made.depositId)).status).toBe("PENDING");
    expect(await settled(made.walletId)).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("what the store says decides (AC1, AC4)", () => {
  beforeEach(async () => {
    await connect();
    await product();
  });

  it("purchased: credits once, asks the documented address with the key in its header, and consumes", async () => {
    const made = await begun("buyer@example.com");
    storeAnswers({ validate: () => ({ status: 200, body: PURCHASED(made.payload) }) });

    const res = await confirm(made);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(await settled(made.walletId)).toBe(10_000);
    expect(await depositRow(made.depositId)).toMatchObject({
      status: "PAID",
      // The token is the only name the store has for a purchase.
      providerPurchaseId: TOKEN,
    });

    const [url, init] = callsTo("/validate/")[0]!;
    expect(url).toBe(`${CAFEBAZAAR_API_BASE}/validate/${PACKAGE}/inapp/${SKU}/purchases/${TOKEN}/`);
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>)["CAFEBAZAAR-PISHKHAN-API-SECRET"]).toBe(
      API_SECRET,
    );
    expect(url).not.toContain(API_SECRET);

    const [consumeUrl, consumeInit] = callsTo("/consume/")[0]!;
    expect(consumeUrl).toBe(`${CAFEBAZAAR_API_BASE}/consume/${PACKAGE}/purchases/`);
    expect(consumeInit.method).toBe("POST");
    expect(JSON.parse(String(consumeInit.body))).toEqual({ token: TOKEN });

    // The same receipt again answers PAID and credits nothing.
    expect((await confirm(made)).statusCode).toBe(200);
    expect(await settled(made.walletId)).toBe(10_000);
  });

  it("consumed already (the client's SDK got there first): still one credit, and a second consume refused by the store is not an error", async () => {
    const made = await begun("consumed@example.com");
    storeAnswers({
      // `0` is CONSUMED at this store: the reverse of the API it is shaped after.
      validate: () => ({
        status: 200,
        body: { ...PURCHASED(made.payload), consumptionState: 0 },
      }),
      consume: () => ({ status: 400, body: ALREADY_CONSUMED }),
    });

    expect((await confirm(made)).statusCode).toBe(200);
    expect(await settled(made.walletId)).toBe(10_000);
    expect(logged.map((args) => JSON.stringify(args))).not.toContainEqual(
      expect.stringContaining("receipt not acknowledged"),
    );
  });

  it("🔴 refunded: the deposit is closed and nothing is credited", async () => {
    const made = await begun("refunded@example.com");
    storeAnswers({
      validate: () => ({ status: 200, body: { ...PURCHASED(made.payload), purchaseState: 1 } }),
    });

    expect((await confirm(made)).statusCode).toBe(422);
    expect((await depositRow(made.depositId)).status).toBe("FAILED");
    expect(await settled(made.walletId)).toBe(0);
    expect(callsTo("/consume/")).toHaveLength(0);
  });

  it("🔴 a token the store does not know, or a purchase of another package, credits nothing and stays open", async () => {
    const made = await begun("forged@example.com");
    for (const body of [NOT_FOUND, WRONG_PACKAGE]) {
      storeAnswers({ validate: () => ({ status: 404, body }) });
      expect((await confirm(made)).statusCode).toBe(200);
      expect((await depositRow(made.depositId)).status).toBe("PENDING");
      expect(await settled(made.walletId)).toBe(0);
    }
    expect(callsTo("/consume/")).toHaveLength(0);
  });

  it("🔴 a purchase made for somebody else's deposit is not this one's", async () => {
    const made = await begun("other@example.com");
    storeAnswers({
      validate: () => ({ status: 200, body: PURCHASED("a-payload-of-another-deposit") }),
    });
    expect((await confirm(made)).statusCode).toBe(422);
    expect(await settled(made.walletId)).toBe(0);
  });

  it("🔴 an answer without the two fields that carry it is not a purchase", async () => {
    const made = await begun("empty@example.com");
    storeAnswers({ validate: () => ({ status: 200, body: {} }) });
    expect((await confirm(made)).statusCode).toBe(200);
    expect((await depositRow(made.depositId)).status).toBe("PENDING");
    expect(await settled(made.walletId)).toBe(0);
  });

  it("a store that is down, or cannot be reached, has not said no: the deposit stays open", async () => {
    const made = await begun("down@example.com");
    storeAnswers({ validate: () => ({ status: 503 }) });
    expect((await confirm(made)).statusCode).toBe(200);
    storeAnswers({
      validate: () => Promise.reject(new Error(`connect ETIMEDOUT …/purchases/${TOKEN}/`)),
    });
    expect((await confirm(made)).statusCode).toBe(200);
    expect((await depositRow(made.depositId)).status).toBe("PENDING");
    expect(await settled(made.walletId)).toBe(0);

    // And once it answers, the same receipt is confirmed.
    storeAnswers({ validate: () => ({ status: 200, body: PURCHASED(made.payload) }) });
    await confirm(made);
    expect(await settled(made.walletId)).toBe(10_000);
  });
});

describe("a key the store refuses (AC2)", () => {
  it("🔴 credits nothing, leaves the deposit open, and tells an operator once a day", async () => {
    await connect();
    await product();
    const made = await begun("refused@example.com");
    storeAnswers({ validate: () => ({ status: 401, body: { error: "unauthorized" } }) });

    expect((await confirm(made)).statusCode).toBe(200);
    expect((await confirm(made)).statusCode).toBe(200);
    expect((await depositRow(made.depositId)).status).toBe("PENDING");
    expect(await settled(made.walletId)).toBe(0);

    const told = notifyMock.notify.mock.calls.filter(
      ([key]) => key === "wallet.receipt_provider_refused",
    );
    expect(told).toHaveLength(2);
    expect(told[0]![1]).toEqual({ providerKey: "cafebazaar", httpStatus: "401" });
    // The same key both times: the engine sends one message for one day.
    const keys = told.map(([, , options]) => (options as { dedupeKey: string }).dedupeKey);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toMatch(/^wallet-receipt-provider-refused:cafebazaar:\d{4}-\d{2}-\d{2}$/);
  });
});

describe("no log line holds the token or the key (AC6)", () => {
  it("🔒 over every failure that is logged", async () => {
    await connect();
    await product();
    const made = await begun("logged@example.com");
    const failures: Parameters<typeof storeAnswers>[0][] = [
      { validate: () => ({ status: 401, body: { error: API_SECRET } }) },
      { validate: () => ({ status: 500, body: { error: TOKEN, error_description: API_SECRET } }) },
      {
        validate: () =>
          Promise.reject(new Error(`getaddrinfo …/purchases/${TOKEN}/ ${API_SECRET}`)),
      },
      {
        validate: () => ({ status: 200, body: PURCHASED(made.payload) }),
        consume: () => ({ status: 500, body: { error_description: TOKEN } }),
      },
    ];
    for (const answers of failures) {
      storeAnswers(answers);
      await confirm(made);
    }
    // Non-vacuous: every one of those was logged.
    expect(logged.length).toBeGreaterThanOrEqual(failures.length);
    const text = logged
      .map((args) =>
        args
          .map((arg) => {
            const err = (arg as { err?: Error } | null)?.err;
            return `${JSON.stringify(arg)} ${err ? `${err.name} ${err.message} ${err.stack} ${String(err.cause)}` : ""}`;
          })
          .join(" "),
      )
      .join("\n");
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(API_SECRET);
    const told = JSON.stringify(notifyMock.notify.mock.calls);
    expect(told).not.toContain(TOKEN);
    expect(told).not.toContain(API_SECRET);
  });
});

describe("a purchase the store takes back after the credit (AC5)", () => {
  const NOW = new Date();

  async function paid(email: string, token: string) {
    const made = await begun(email);
    storeAnswers({ validate: () => ({ status: 200, body: PURCHASED(made.payload) }) });
    expect((await confirm(made, token)).statusCode).toBe(200);
    vi.clearAllMocks();
    return made;
  }

  beforeEach(async () => {
    await connect();
    await product();
  });

  it("🔴 the re-check takes the credit back exactly once, and does not ask about it again", async () => {
    const made = await paid("taken-back@example.com", "token-a");
    storeAnswers({
      validate: () => ({ status: 200, body: { ...PURCHASED(made.payload), purchaseState: 1 } }),
    });

    expect(await recheckTopUpRefunds(NOW)).toEqual({
      asked: 1,
      refunded: 1,
      reversed: 1,
      frozen: 0,
      failed: 0,
    });
    const [url] = callsTo("/validate/")[0]!;
    expect(url).toBe(`${CAFEBAZAAR_API_BASE}/validate/${PACKAGE}/inapp/${SKU}/purchases/token-a/`);
    expect(await settled(made.walletId)).toBe(0);
    expect((await depositRow(made.depositId)).status).toBe("REVERSED");

    expect(await recheckTopUpRefunds(NOW)).toMatchObject({ asked: 0, reversed: 0 });
    expect(callsTo("/validate/")).toHaveLength(1);
    expect(
      await prisma.walletLedgerEntry.count({
        where: { walletId: made.walletId, direction: "DEBIT" },
      }),
    ).toBe(1);
    // A re-check consumes nothing and refunds nothing at the store.
    expect(callsTo("/consume/")).toHaveLength(0);
  });

  it("a purchase that still stands is stamped and left alone, and the one asked longest ago goes first", async () => {
    const first = await paid("first@example.com", "token-1");
    const second = await paid("second@example.com", "token-2");
    await prisma.walletDeposit.update({
      where: { id: first.depositId },
      data: { refundCheckedAt: new Date(NOW.getTime() - 60_000) },
    });
    storeAnswers({ validate: () => ({ status: 200, body: PURCHASED("x") }) });

    expect(await recheckTopUpRefunds(NOW)).toMatchObject({ asked: 2, refunded: 0, reversed: 0 });
    expect(callsTo("/validate/").map(([url]) => url.split("/purchases/")[1])).toEqual([
      "token-2/",
      "token-1/",
    ]);
    for (const made of [first, second]) {
      expect(await depositRow(made.depositId)).toMatchObject({
        status: "PAID",
        refundCheckedAt: NOW,
      });
      expect(await settled(made.walletId)).toBe(10_000);
    }
  });

  it("🔴 a store that does not know the purchase today, or cannot be asked, takes nobody's money", async () => {
    const made = await paid("kept@example.com", "token-k");
    storeAnswers({ validate: () => ({ status: 404, body: NOT_FOUND }) });
    expect(await recheckTopUpRefunds(NOW)).toMatchObject({ asked: 1, refunded: 0 });

    storeAnswers({ validate: () => ({ status: 503 }) });
    expect(await recheckTopUpRefunds(NOW)).toMatchObject({ asked: 0, failed: 1 });

    expect((await depositRow(made.depositId)).status).toBe("PAID");
    expect(await settled(made.walletId)).toBe(10_000);
  });

  it("stops asking a store that is down after three failures in a run", async () => {
    for (let i = 0; i < 5; i++) await paid(`many-${i}@example.com`, `token-m${i}`);
    storeAnswers({ validate: () => ({ status: 503 }) });
    expect(await recheckTopUpRefunds(NOW)).toMatchObject({ asked: 0, failed: 3 });
    expect(callsTo("/validate/")).toHaveLength(3);
  });

  it("asks only about recent purchases, and about none while the store is not connected", async () => {
    const old = await paid("old@example.com", "token-old");
    await prisma.walletDeposit.update({
      where: { id: old.depositId },
      data: { paidAt: new Date(NOW.getTime() - TOP_UP_REFUND_RECHECK_WINDOW_MS - 1000) },
    });
    const recent = await paid("recent@example.com", "token-new");
    storeAnswers({ validate: () => ({ status: 200, body: PURCHASED("x") }) });
    await recheckTopUpRefunds(NOW);
    expect(callsTo("/validate/").map(([url]) => url.split("/purchases/")[1])).toEqual([
      "token-new/",
    ]);

    await setting(CAFEBAZAAR_API_SECRET_KEY, "");
    fetchMock.mockClear();
    await prisma.walletDeposit.update({
      where: { id: recent.depositId },
      data: { refundCheckedAt: null },
    });
    expect(await recheckTopUpRefunds(NOW)).toMatchObject({ refunded: 0, reversed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await settled(recent.walletId)).toBe(10_000);
  });
});
