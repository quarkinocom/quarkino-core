import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));
const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asUser } = await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");
const { setFeature } = await import("../../helpers/features.js");
const walletRepo = await import("../../../src/repositories/wallet/wallet.repository.js");

/**
 * A wallet's statement, at the staff door (M80 T80.4).
 *
 * The three reads the customer has under `/me/wallets/{id}`, for any wallet:
 * the entries by cursor, one entry, and what a range adds up to. Both doors
 * call one service (`src/services/wallet/wallet-statement.service.ts`) and
 * answer one set of schemas, so what is held here is what differs: who may
 * read, that no owner is asked for, and that the answer is the one the
 * customer's door gives for the same wallet. The reads themselves
 * (paging while entries are written, the range's edges, the kind filter) are
 * held at the customer's door, `test/endpoint/wallet/statement.test.ts`.
 */

let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  fakeRedis.store.clear();
  vi.clearAllMocks();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await setFeature("wallet", true);
  cookie = (await asAdmin(app, ["users:manage"])).cookie;
});

const GUEST = Symbol("guest");
const get = (url: string, actor: string | typeof GUEST = cookie): Promise<LightMyRequestResponse> =>
  app.inject({ method: "GET", url, ...(actor === GUEST ? {} : { headers: { cookie: actor } }) });

/** A customer's wallet with a credit, a payment and a refund, one a day from 1 January 2026. */
async function customerWallet() {
  const customer = await asUser(app);
  const wallet = await walletRepo.ensureWallet({
    ownerUserId: customer.id,
    currencyCode: "EUR",
    code: "main-eur",
    title: "Store credit",
    isDefault: true,
  });
  const write = (
    direction: "CREDIT" | "DEBIT",
    amountMinor: number,
    kind: string,
    order?: string,
  ) =>
    walletRepo.appendEntry({
      walletId: wallet.id,
      direction,
      amountMinor,
      kind,
      ...(order ? { referenceType: "order", referenceId: order } : {}),
    });
  await write("CREDIT", 5_000, "ADMIN_ADJUST");
  await write("DEBIT", 1_200, "ORDER_PAYMENT", "ord-1");
  await write("CREDIT", 200, "ORDER_REFUND", "ord-1");
  const entries = await prisma.walletLedgerEntry.findMany({
    where: { walletId: wallet.id },
    orderBy: { code: "asc" },
  });
  for (const [day, entry] of entries.entries()) {
    await prisma.walletLedgerEntry.update({
      where: { id: entry.id },
      data: { createdAt: new Date(Date.UTC(2026, 0, 1 + day, 12)) },
    });
  }
  return { customer, wallet, entries };
}

async function expectGuarded(url: string) {
  // `coupons:manage` administers something, and not customers.
  const weak = await asAdminWithCapability(app, ["coupons:manage"]);
  const customer = await asUser(app);
  expectError(await get(url, GUEST), 401, "UNAUTHORIZED");
  expectError(await get(url, weak.cookie), 403, "FORBIDDEN");
  expectError(await get(url, customer.cookie), 403, "FORBIDDEN");
}

const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString();

describe("GET /admin/wallets/{id}/entries — any wallet's statement", () => {
  it("S1 reads a customer's wallet without being its owner, newest first", async () => {
    const { wallet } = await customerWallet();
    const res = await get(`/admin/wallets/${wallet.id}/entries`);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const body = res.json() as {
      items: Record<string, unknown>[];
      nextCursor: string | null;
      limit: number;
    };
    expect(
      body.items.map((e) => [e.kind, e.direction, e.amountMinor, e.balanceAfterMinor]),
    ).toEqual([
      ["ORDER_REFUND", "CREDIT", 200, 4_000],
      ["ORDER_PAYMENT", "DEBIT", 1_200, 3_800],
      ["ADMIN_ADJUST", "CREDIT", 5_000, 5_000],
    ]);
    expect(body.items[0]).toMatchObject({
      currencyCode: "EUR",
      reference: { type: "order", id: "ord-1" },
    });
    expect(body).toMatchObject({ nextCursor: null, limit: 20 });
  });

  it("S2 pages by cursor and takes the customer door's filters", async () => {
    const { wallet } = await customerWallet();
    const base = `/admin/wallets/${wallet.id}/entries`;
    const first = (await get(`${base}?limit=2`)).json() as {
      items: { amountMinor: number }[];
      nextCursor: string;
    };
    expect(first.items.map((e) => e.amountMinor)).toEqual([200, 1_200]);
    const second = (await get(`${base}?limit=2&cursor=${first.nextCursor}`)).json() as {
      items: { amountMinor: number }[];
      nextCursor: string | null;
    };
    expect(second.items.map((e) => e.amountMinor)).toEqual([5_000]);
    expect(second.nextCursor).toBeNull();

    const amounts = async (query: string) =>
      ((await get(`${base}${query}`)).json() as { items: { amountMinor: number }[] }).items.map(
        (e) => e.amountMinor,
      );
    expect(await amounts("?kind=ORDER_PAYMENT")).toEqual([1_200]);
    expect(await amounts(`?from=${day(2)}&to=${day(3)}`)).toEqual([1_200]);
  });

  it("S3 refuses what the customer's door refuses, in the same words", async () => {
    const { wallet } = await customerWallet();
    const base = `/admin/wallets/${wallet.id}/entries`;
    expectValidationError(await get(`${base}?limit=101`), "limit");
    const unknown = await get(`${base}?kind=NO_SUCH_KIND`);
    expectError(unknown, 400);
    expect(unknown.json().error.key).toBe("wallet.unknown_kind");
    const cursor = await get(`${base}?cursor=not-a-cursor`);
    expectError(cursor, 400);
    expect(cursor.json().error.key).toBe("pagination.invalid_cursor");
  });

  it("S4 answers 404 for a wallet that does not exist", async () => {
    const res = await get("/admin/wallets/wallet-that-never-existed/entries");
    expectError(res, 404);
    expect(res.json().error.key).toBe("wallet.not_found");
  });

  it("S5 refuses a guest, an admin without users:manage and a customer", async () => {
    const { wallet } = await customerWallet();
    await expectGuarded(`/admin/wallets/${wallet.id}/entries`);
  });

  it("S6 🔴 a customer cannot read their own statement through the staff door", async () => {
    const { customer, wallet } = await customerWallet();
    expectError(
      await get(`/admin/wallets/${wallet.id}/entries`, customer.cookie),
      403,
      "FORBIDDEN",
    );
  });

  it("S7 🔴 carries no credential material and is not cached", async () => {
    const { wallet } = await customerWallet();
    const res = await get(`/admin/wallets/${wallet.id}/entries`);
    expectNoPii(res.json());
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("S8 🔴 with the wallet feature off the staff door 404s too", async () => {
    const { wallet } = await customerWallet();
    await setFeature("wallet", false);
    expectError(await get(`/admin/wallets/${wallet.id}/entries`), 404);
  });
});

describe("GET /admin/wallets/{id}/entries/{entryId} — one entry of any wallet", () => {
  it("S1 answers the entry the customer's door answers for it", async () => {
    const { customer, wallet, entries } = await customerWallet();
    const payment = entries[1]!;
    const res = await get(`/admin/wallets/${wallet.id}/entries/${payment.id}`);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json().entry).toMatchObject({
      id: payment.id,
      code: payment.code,
      kind: "ORDER_PAYMENT",
      direction: "DEBIT",
      amountMinor: 1_200,
      balanceAfterMinor: 3_800,
      reference: { type: "order", id: "ord-1" },
    });
    const theirs = await get(`/me/wallets/${wallet.id}/entries/${payment.id}`, customer.cookie);
    expect(res.json()).toEqual(theirs.json());
  });

  it("S2 answers 404 for an unknown wallet, and a 404 of its own for an entry not in the wallet", async () => {
    const { wallet, entries } = await customerWallet();
    const other = await customerWallet();

    const noWallet = await get(
      `/admin/wallets/wallet-that-never-existed/entries/${entries[0]!.id}`,
    );
    expectError(noWallet, 404);
    expect(noWallet.json().error.key).toBe("wallet.not_found");
    const noEntry = await get(`/admin/wallets/${wallet.id}/entries/entry-that-never-existed`);
    expectError(noEntry, 404);
    expect(noEntry.json().error.key).toBe("wallet.entry_not_found");
    // A real entry, of another wallet: the path says which wallet it must be in.
    const elsewhere = await get(`/admin/wallets/${wallet.id}/entries/${other.entries[0]!.id}`);
    expectError(elsewhere, 404);
    expect(elsewhere.json().error.key).toBe("wallet.entry_not_found");
  });

  it("S3 refuses a guest, an admin without users:manage and a customer", async () => {
    const { wallet, entries } = await customerWallet();
    await expectGuarded(`/admin/wallets/${wallet.id}/entries/${entries[0]!.id}`);
  });

  it("S4 🔴 carries no credential material, is not cached, and the feature gates it", async () => {
    const { wallet, entries } = await customerWallet();
    const url = `/admin/wallets/${wallet.id}/entries/${entries[0]!.id}`;
    const res = await get(url);
    expectNoPii(res.json());
    expect(res.headers["cache-control"]).toBe("no-store");
    await setFeature("wallet", false);
    expectError(await get(url), 404);
  });
});

describe("GET /admin/wallets/{id}/summary — what a range of any wallet adds up to", () => {
  it("S1 totals the whole ledger by kind, closing on the wallet's balance", async () => {
    const { wallet } = await customerWallet();
    const res = await get(`/admin/wallets/${wallet.id}/summary`);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json()).toEqual({
      walletId: wallet.id,
      currencyCode: "EUR",
      from: null,
      to: null,
      openingMinor: 0,
      closingMinor: 4_000,
      kinds: [
        { kind: "ADMIN_ADJUST", direction: "CREDIT", count: 1, totalMinor: 5_000 },
        { kind: "ORDER_PAYMENT", direction: "DEBIT", count: 1, totalMinor: 1_200 },
        { kind: "ORDER_REFUND", direction: "CREDIT", count: 1, totalMinor: 200 },
      ],
    });
  });

  it("S2 a second input: a range, with the balance on either side of it, as the customer's door answers", async () => {
    const { customer, wallet } = await customerWallet();
    const query = `?from=${day(2)}&to=${day(3)}`;
    const res = await get(`/admin/wallets/${wallet.id}/summary${query}`);
    expect(res.json()).toMatchObject({
      from: day(2),
      to: day(3),
      openingMinor: 5_000,
      closingMinor: 3_800,
      kinds: [{ kind: "ORDER_PAYMENT", direction: "DEBIT", count: 1, totalMinor: 1_200 }],
    });
    const theirs = await get(`/me/wallets/${wallet.id}/summary${query}`, customer.cookie);
    expect(res.json()).toEqual(theirs.json());
  });

  it("S3 refuses a range that ends before it begins, and answers 404 for an unknown wallet", async () => {
    const { wallet } = await customerWallet();
    const backwards = await get(`/admin/wallets/${wallet.id}/summary?from=${day(3)}&to=${day(2)}`);
    expectError(backwards, 400);
    expect(backwards.json().error.key).toBe("wallet.invalid_range");
    expectValidationError(await get(`/admin/wallets/${wallet.id}/summary?from=never`), "from");
    expectError(await get("/admin/wallets/wallet-that-never-existed/summary"), 404);
  });

  it("S4 refuses a guest, an admin without users:manage and a customer", async () => {
    const { wallet } = await customerWallet();
    await expectGuarded(`/admin/wallets/${wallet.id}/summary`);
  });

  it("S5 🔴 carries no credential material, is not cached, and the feature gates it", async () => {
    const { wallet } = await customerWallet();
    const url = `/admin/wallets/${wallet.id}/summary`;
    const res = await get(url);
    expectNoPii(res.json());
    expect(res.headers["cache-control"]).toBe("no-store");
    await setFeature("wallet", false);
    expectError(await get(url), 404);
  });
});
