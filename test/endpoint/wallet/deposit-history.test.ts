import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectNoPii, expectValidationError } from "../../helpers/contract.js";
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
const { makeCustomer, provisionWallet } = await import("./_fixtures.js");
const {
  METHOD,
  REJECT_REASON,
  makeHistory,
  openedAt,
  probeGateways,
  probeStore,
  seedHistoryInstance,
} = await import("./_deposit-history.js");

type DepositBody = import("./_deposit-history.js").DepositBody;
type PageBody = import("./_deposit-history.js").PageBody;

/**
 * What a person bought, read back (M81 T81.10): the deposits of one of their
 * wallets by cursor, and one in full.
 *
 * The history is `_deposit-history.ts`'s: a paid, a pending, a refused and a
 * reversed deposit, each brought to its state through the product's own door,
 * then dated out of the order they were made in.
 */

let app: FastifyInstance;
/** The same instance without payments: nobody answers `wallet.deposit.payments`. */
let bare: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: ["wallet", "payments", probeGateways, probeStore] });
  bare = await buildApp({ modules: ["wallet", probeStore] });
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
  await seedHistoryInstance();
});

const list = (
  cookie: string | undefined,
  walletId: string,
  query = "",
  instance: FastifyInstance = app,
) =>
  instance.inject({
    method: "GET",
    url: `/me/wallets/${walletId}/deposits${query}`,
    headers: cookie ? { cookie } : {},
  });

const one = (
  cookie: string | undefined,
  walletId: string,
  depositId: string,
  instance: FastifyInstance = app,
) =>
  instance.inject({
    method: "GET",
    url: `/me/wallets/${walletId}/deposits/${depositId}`,
    headers: cookie ? { cookie } : {},
  });

describe("GET /me/wallets/{id}/deposits — a person's top-ups, newest first", () => {
  it("AC1 — a paid, a pending, a rejected and a reversed deposit are answered, newest first, each with its state", async () => {
    const history = await makeHistory(app, "buyer@example.com");

    const res = await list(history.customer.cookie, history.walletId);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.headers["cache-control"]).toContain("no-store");
    const body = res.json() as PageBody;
    expect(body.nextCursor).toBeNull();
    expect(body.items.map((item) => item.depositId)).toEqual(history.newestFirst);
    const byId = new Map(body.items.map((item) => [item.depositId, item]));

    // PAID: 10,000 TKN for 50,000 IRT, through the gateway.
    expect(byId.get(history.paid)).toEqual({
      depositId: history.paid,
      walletId: history.walletId,
      status: "PAID",
      amountMinor: 10_000,
      currencyCode: "TKN",
      priceMinor: 50_000,
      priceCurrencyCode: "IRT",
      product: { key: "tokens_10k", title: "10,000 tokens" },
      paidBy: { kind: "method", key: METHOD.redirect, label: "Card (gateway)" },
      payment: { trackingCode: history.tracking.paid, status: "CONFIRMED" },
      rejectReason: null,
      entryId: expect.any(String) as string,
      createdAt: openedAt(30).toISOString(),
      paidAt: expect.any(String) as string,
    });
    // PENDING: a free amount, so what is paid is what is credited.
    expect(byId.get(history.pending)).toMatchObject({
      status: "PENDING",
      amountMinor: 7_000,
      currencyCode: "TKN",
      priceMinor: 7_000,
      priceCurrencyCode: "TKN",
      product: null,
      // The name the payer chose the method by, not its internal title.
      paidBy: { kind: "method", key: METHOD.offline, label: "Card to card" },
      payment: { trackingCode: history.tracking.pending, status: "PENDING" },
      rejectReason: null,
      entryId: null,
      paidAt: null,
    });
    // FAILED: refused by an operator.
    expect(byId.get(history.rejected)).toMatchObject({
      status: "FAILED",
      product: { key: "tokens_10k", title: "10,000 tokens" },
      paidBy: { kind: "method", key: METHOD.offline, label: "Card to card" },
      payment: { trackingCode: history.tracking.rejected, status: "FAILED" },
      rejectReason: REJECT_REASON,
      entryId: null,
      paidAt: null,
    });
    // REVERSED: bought at a store, so there is no payment here.
    expect(byId.get(history.reversed)).toMatchObject({
      status: "REVERSED",
      amountMinor: 100,
      priceMinor: 990,
      priceCurrencyCode: "IRT",
      product: { key: "coins_100", title: "100 coins" },
      paidBy: { kind: "store", providerKey: "probe_store" },
      payment: null,
      rejectReason: null,
    });
    // The entry that credited the paid one is an entry of this wallet.
    expect(
      await prisma.walletLedgerEntry.findUniqueOrThrow({
        where: { id: byId.get(history.paid)!.entryId! },
      }),
    ).toMatchObject({ walletId: history.walletId, direction: "CREDIT", amountMinor: 10_000 });
    // A person's own history names no owner and carries nothing personal.
    expect(Object.keys(body.items[0]!)).not.toContain("userId");
    expectNoPii(body);
  });

  it("AC1 — it pages by cursor without a repeat, across two deposits opened at one instant", async () => {
    const history = await makeHistory(app, "pager@example.com");

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let pageNo = 0; pageNo < 6; pageNo += 1) {
      const res = await list(
        history.customer.cookie,
        history.walletId,
        `?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
      const body = res.json() as PageBody;
      expect(body.limit).toBe(1);
      expect(body.items).toHaveLength(1);
      seen.push(body.items[0]!.depositId);
      cursor = body.nextCursor;
      if (cursor === null) break;
    }

    // Each once, in the order of the whole list: the tie at one instant is
    // where a cursor of the instant alone would skip or repeat.
    expect(seen).toEqual(history.newestFirst);
  });

  it("AC1 — a deposit opened while a client pages is not repeated on the next page", async () => {
    const history = await makeHistory(app, "racing@example.com");
    const first = (
      await list(history.customer.cookie, history.walletId, "?limit=2")
    ).json() as PageBody;
    expect(first.items.map((item) => item.depositId)).toEqual(history.newestFirst.slice(0, 2));

    // A fifth deposit, newer than everything read so far.
    const late = await app.inject({
      method: "POST",
      url: `/me/wallets/${history.walletId}/deposits`,
      headers: { cookie: history.customer.cookie },
      payload: { amountMinor: 1, methodKey: METHOD.offline },
    });
    expect(late.statusCode, late.body.slice(0, 200)).toBe(201);

    const second = (
      await list(
        history.customer.cookie,
        history.walletId,
        `?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`,
      )
    ).json() as PageBody;
    expect(second.items.map((item) => item.depositId)).toEqual(history.newestFirst.slice(2));
    expect(second.nextCursor).toBeNull();
  });

  it("filters by status, and an unknown status is refused by the schema", async () => {
    const history = await makeHistory(app, "filter@example.com");

    for (const [status, id] of [
      ["PAID", history.paid],
      ["PENDING", history.pending],
      ["FAILED", history.rejected],
      ["REVERSED", history.reversed],
    ] as const) {
      const body = (
        await list(history.customer.cookie, history.walletId, `?status=${status}`)
      ).json() as PageBody;
      expect(
        body.items.map((item) => [item.depositId, item.status]),
        status,
      ).toEqual([[id, status]]);
    }
    expect(
      (
        (
          await list(history.customer.cookie, history.walletId, "?status=CANCELLED")
        ).json() as PageBody
      ).items,
    ).toEqual([]);
    expectValidationError(
      await list(history.customer.cookie, history.walletId, "?status=paid"),
      "status",
    );
  });

  it("a wallet with no deposit answers an empty page, not a 404", async () => {
    const customer = await makeCustomer(app, "none@example.com");
    const wallet = await provisionWallet(app, customer);

    const res = await list(customer.cookie, wallet.id);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ items: [], nextCursor: null, limit: 20 });
  });

  it("AC2 — another person's wallet is 404, the answer a wallet that does not exist gets", async () => {
    const history = await makeHistory(app, "owner@example.com");
    const stranger = await makeCustomer(app, "stranger@example.com");
    await provisionWallet(app, stranger);

    const foreign = await list(stranger.cookie, history.walletId);
    const missing = await list(stranger.cookie, "no-such-wallet");

    expect(expectError(foreign, 404, "NOT_FOUND").key).toBe("wallet.not_found");
    expect(expectError(missing, 404, "NOT_FOUND").key).toBe("wallet.not_found");
    // Indistinguishable: a guessed id learns nothing.
    expect(foreign.json()).toEqual(missing.json());
  });

  it("a cursor of another list, or an edited one, is refused", async () => {
    const history = await makeHistory(app, "cursor@example.com");
    const first = (
      await list(history.customer.cookie, history.walletId, "?limit=1")
    ).json() as PageBody;
    const cursor = first.nextCursor!;
    const edited = `${cursor.slice(0, -2)}${cursor.endsWith("aa") ? "bb" : "aa"}`;

    const res = await list(
      history.customer.cookie,
      history.walletId,
      `?cursor=${encodeURIComponent(edited)}`,
    );

    expect(expectError(res, 400, "BAD_REQUEST").key).toBe("pagination.invalid_cursor");
  });

  it("refuses a limit above the maximum and an undeclared query", async () => {
    const history = await makeHistory(app, "bounds@example.com");
    expectValidationError(
      await list(history.customer.cookie, history.walletId, "?limit=101"),
      "limit",
    );
    expect(
      (await list(history.customer.cookie, history.walletId, "?userId=someone")).statusCode,
    ).toBe(400);
  });

  it("answers 401 to nobody signed in, and 404 while the wallet feature is off", async () => {
    const history = await makeHistory(app, "gate@example.com");
    expectError(await list(undefined, history.walletId), 401, "UNAUTHORIZED");

    const { setFeature } = await import("./_fixtures.js");
    await setFeature("wallet", false);
    expect((await list(history.customer.cookie, history.walletId)).statusCode).toBe(404);
  });

  it("where no module takes payments, a deposit shows what the wallet itself knows", async () => {
    // Opened in the full instance, read in one without payments: the same rows.
    const history = await makeHistory(app, "bare@example.com");

    const res = await list(history.customer.cookie, history.walletId, "", bare);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const byId = new Map((res.json() as PageBody).items.map((item) => [item.depositId, item]));
    // The method's key is the deposit's own; its name and the payment are not.
    expect(byId.get(history.paid)).toMatchObject({
      status: "PAID",
      paidBy: { kind: "method", key: METHOD.redirect, label: null },
      payment: null,
      rejectReason: null,
    });
    expect(byId.get(history.rejected)).toMatchObject({
      status: "FAILED",
      paidBy: { kind: "method", key: METHOD.offline, label: null },
      payment: null,
      rejectReason: null,
    });
    expect(byId.get(history.reversed)).toMatchObject({
      paidBy: { kind: "store", providerKey: "probe_store" },
      payment: null,
    });
  });

  it("names the product as it was when the deposit was opened, after the product is renamed", async () => {
    const history = await makeHistory(app, "renamed@example.com");
    await prisma.walletTopUpProduct.update({
      where: { key: "tokens_10k" },
      data: { title: "Starter pack", priceMinor: 99_000 },
    });

    const body = (await list(history.customer.cookie, history.walletId)).json() as PageBody;

    const paid = body.items.find((item) => item.depositId === history.paid) as DepositBody;
    expect(paid.product).toEqual({ key: "tokens_10k", title: "10,000 tokens" });
    expect(paid.priceMinor).toBe(50_000);
  });
});

describe("GET /me/wallets/{id}/deposits/{depositId} — one top-up, in full", () => {
  it("AC3 — a deposit rejected by an operator with a reason carries the reason", async () => {
    const history = await makeHistory(app, "refused@example.com");

    const res = await one(history.customer.cookie, history.walletId, history.rejected);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.headers["cache-control"]).toContain("no-store");
    const { deposit } = res.json() as { deposit: DepositBody };
    expect(deposit).toMatchObject({
      depositId: history.rejected,
      walletId: history.walletId,
      status: "FAILED",
      amountMinor: 10_000,
      currencyCode: "TKN",
      priceMinor: 50_000,
      priceCurrencyCode: "IRT",
      product: { key: "tokens_10k", title: "10,000 tokens" },
      paidBy: { kind: "method", key: METHOD.offline, label: "Card to card" },
      payment: { trackingCode: history.tracking.rejected, status: "FAILED" },
      rejectReason: REJECT_REASON,
    });
    // Read back: the reason is the one the payment's row holds, and the
    // deposit was closed by that refusal.
    const attempt = await prisma.paymentTransaction.findFirstOrThrow({
      where: { relatedType: "wallet_deposit", relatedId: history.rejected },
    });
    expect(attempt).toMatchObject({ status: "FAILED", reason: REJECT_REASON });
    expect(
      (await prisma.walletDeposit.findUniqueOrThrow({ where: { id: history.rejected } })).status,
    ).toBe("FAILED");
  });

  it("answers each of the four as the list does", async () => {
    const history = await makeHistory(app, "same@example.com");
    const listed = (await list(history.customer.cookie, history.walletId)).json() as PageBody;

    for (const item of listed.items) {
      const res = await one(history.customer.cookie, history.walletId, item.depositId);
      expect(res.statusCode).toBe(200);
      expect((res.json() as { deposit: DepositBody }).deposit).toEqual(item);
    }
  });

  it("a failed gateway payment is not shown as an operator's refusal", async () => {
    const history = await makeHistory(app, "declined@example.com");
    // The payment failed with no person's word behind it.
    await prisma.paymentTransaction.updateMany({
      where: { relatedType: "wallet_deposit", relatedId: history.pending },
      data: { status: "FAILED", reason: null },
    });

    const res = await one(history.customer.cookie, history.walletId, history.pending);

    expect((res.json() as { deposit: DepositBody }).deposit).toMatchObject({
      payment: { status: "FAILED" },
      rejectReason: null,
    });
  });

  it("AC2 — another person's deposit, and one's own deposit under another wallet, are 404", async () => {
    const mine = await makeHistory(app, "mine@example.com", "a");
    const theirs = await makeHistory(app, "theirs@example.com", "b");

    // Their wallet, their deposit: the wallet is not mine.
    const foreignWallet = await one(mine.customer.cookie, theirs.walletId, theirs.paid);
    expect(expectError(foreignWallet, 404, "NOT_FOUND").key).toBe("wallet.not_found");
    // My wallet, their deposit: the deposit is not in it.
    const foreignDeposit = await one(mine.customer.cookie, mine.walletId, theirs.paid);
    expect(expectError(foreignDeposit, 404, "NOT_FOUND").key).toBe("wallet.deposit_not_found");
    // Their wallet, my deposit: naming my own row does not open their wallet.
    const crossed = await one(mine.customer.cookie, theirs.walletId, mine.paid);
    expect(expectError(crossed, 404, "NOT_FOUND").key).toBe("wallet.not_found");
    // And a deposit nobody has is the answer a foreign one got.
    const missing = await one(mine.customer.cookie, mine.walletId, "no-such-deposit");
    expect(missing.json()).toEqual(foreignDeposit.json());
    // The rows are where they were: theirs is still theirs to read.
    expect((await one(theirs.customer.cookie, theirs.walletId, theirs.paid)).statusCode).toBe(200);
  });

  it("answers 401 to nobody signed in", async () => {
    const history = await makeHistory(app, "anon@example.com");
    expectError(await one(undefined, history.walletId, history.paid), 401, "UNAUTHORIZED");
  });
});
