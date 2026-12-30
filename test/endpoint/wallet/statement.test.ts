import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { expectError, expectNoPii, expectValidationError } from "../../helpers/contract.js";
import type { Customer, WalletDetailBody, WalletDto } from "./_fixtures.js";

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
const { seedCurrency, setFeature, makeCustomer, makeAdmin, provisionWallet, creditWallet } =
  await import("./_fixtures.js");
const walletRepo = await import("../../../src/repositories/wallet/wallet.repository.js");
const { makeOrder } = await import("../orders/_fixtures.js");
const { encodeCursor } = await import("../../../src/utils/cursor.js");

/**
 * A wallet's statement, at the customer's door (M80 T80.4).
 *
 * `GET /me/wallets/{id}` answers a wallet "with its recent transactions", by
 * page number. A client that shows a statement needs three things that cannot
 * do: a list it can keep reading while entries are written, one entry in full,
 * and what a period adds up to, counted by the server. These are those three.
 *
 * The scenario documents are `docs/endpoints/scenarios/wallet/GET_me_wallets_id_entries.md`,
 * `…_entries_entryId.md` and `…_summary.md`. The staff door has the same reads
 * and its own file, `test/endpoint/admin/wallet-statement.test.ts`.
 */

interface EntryDto {
  id: string;
  code: number | null;
  kind: string;
  direction: "CREDIT" | "DEBIT";
  amountMinor: number;
  balanceAfterMinor: number | null;
  currencyCode: string;
  createdAt: string;
  reference: { type: string; id: string; label?: string } | null;
  reason: string | null;
}
interface EntriesBody {
  items: EntryDto[];
  nextCursor: string | null;
  limit: number;
}
interface SummaryBody {
  walletId: string;
  currencyCode: string;
  from: string | null;
  to: string | null;
  openingMinor: number;
  closingMinor: number;
  kinds: { kind: string; direction: string; count: number; totalMinor: number }[];
}

let app: FastifyInstance;
let admin: Customer;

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
  admin = await makeAdmin(app);
});

const get = (cookie: string | null, url: string): Promise<LightMyRequestResponse> =>
  app.inject({ method: "GET", url, ...(cookie === null ? {} : { headers: { cookie } }) });

/** A customer with a wallet carrying one credit per amount, oldest first. */
async function fundedWallet(email: string, credits: number[]) {
  const customer = await makeCustomer(app, email);
  const wallet = await provisionWallet(app, customer);
  for (const [i, amount] of credits.entries()) {
    const res = await creditWallet(app, admin.cookie, wallet.id, amount, `credit ${i}`);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  }
  return { customer, wallet };
}

/** Put a wallet's entries one day apart from 1 January 2026, in the order they were written. */
async function spreadOverDays(walletId: string): Promise<void> {
  const entries = await prisma.walletLedgerEntry.findMany({
    where: { walletId },
    orderBy: { code: "asc" },
  });
  for (const [day, entry] of entries.entries()) {
    await prisma.walletLedgerEntry.update({
      where: { id: entry.id },
      data: { createdAt: new Date(Date.UTC(2026, 0, 1 + day, 12)) },
    });
  }
}

const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString();

describe("GET /me/wallets/{id}/entries — the statement, by cursor", () => {
  const read = (cookie: string | null, wallet: Pick<WalletDto, "id">, query = "") =>
    get(cookie, `/me/wallets/${wallet.id}/entries${query}`);
  const body = (res: LightMyRequestResponse) => res.json() as EntriesBody;

  it("S1 — a wallet nothing was written to answers an empty page, not an error", async () => {
    const customer = await makeCustomer(app, "empty@example.com");
    const wallet = await provisionWallet(app, customer);

    const res = await read(customer.cookie, wallet);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(body(res)).toEqual({ items: [], nextCursor: null, limit: 20 });
  });

  it("S2 — a second input: three credits, newest first, each with the balance it left", async () => {
    const { customer, wallet } = await fundedWallet("three@example.com", [1_000, 2_000, 3_000]);

    const res = await read(customer.cookie, wallet);
    expect(res.statusCode).toBe(200);
    const { items, nextCursor } = body(res);
    expect(nextCursor).toBeNull();
    expect(items.map((e) => [e.amountMinor, e.balanceAfterMinor, e.reason])).toEqual([
      [3_000, 6_000, "credit 2"],
      [2_000, 3_000, "credit 1"],
      [1_000, 1_000, "credit 0"],
    ]);
    // Every field the statement promises, on the entry a person would quote.
    const stored = await prisma.walletLedgerEntry.findUniqueOrThrow({
      where: { id: items[0]!.id },
    });
    expect(items[0]).toEqual({
      id: stored.id,
      code: stored.code,
      kind: "ADMIN_ADJUST",
      direction: "CREDIT",
      amountMinor: 3_000,
      balanceAfterMinor: 6_000,
      currencyCode: "EUR",
      createdAt: stored.createdAt.toISOString(),
      reference: null,
      reason: "credit 2",
    });
    expect(items[0]!.code).toEqual(expect.any(Number));
  });

  it("S3 — an entry a module wrote names the record it is about", async () => {
    const { customer, wallet } = await fundedWallet("ref@example.com", [1_000]);
    await walletRepo.appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 250,
      kind: "ORDER_REFUND",
      referenceType: "order",
      referenceId: "ord-77",
    });

    const [newest] = body(await read(customer.cookie, wallet)).items;
    expect(newest).toMatchObject({
      kind: "ORDER_REFUND",
      amountMinor: 250,
      reference: { type: "order", id: "ord-77" },
    });
  });

  it("S3 — an entry about an order is labelled with the order's number; one about a gone order is not", async () => {
    const { customer, wallet } = await fundedWallet("label@example.com", [5_000]);
    const order = await makeOrder({ userId: customer.id });
    for (const kind of ["ORDER_PAYMENT", "ORDER_REFUND"] as const) {
      await walletRepo.appendEntry({
        walletId: wallet.id,
        direction: kind === "ORDER_PAYMENT" ? "DEBIT" : "CREDIT",
        amountMinor: 100,
        kind,
        referenceType: "order",
        referenceId: order.id,
      });
    }
    await walletRepo.appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 50,
      kind: "ORDER_REFUND",
      referenceType: "order",
      referenceId: "an-order-that-is-gone",
    });

    const [gone, refund, payment, adjustment] = body(await read(customer.cookie, wallet)).items;
    expect(payment!.reference).toEqual({ type: "order", id: order.id, label: order.orderNumber });
    expect(refund!.reference).toEqual({ type: "order", id: order.id, label: order.orderNumber });
    // A record that no longer exists keeps its id and gains no label.
    expect(gone!.reference).toEqual({ type: "order", id: "an-order-that-is-gone" });
    // A kind that names nothing, the wallet's own adjustment, is unchanged.
    expect(adjustment!.reference).toBeNull();
  });

  it("🔴 S4 — another customer's wallet is a 404, identical to one that does not exist", async () => {
    const { wallet } = await fundedWallet("owner@example.com", [5_000]);
    const stranger = await makeCustomer(app, "stranger@example.com");

    const foreign = await read(stranger.cookie, wallet);
    const missing = await read(stranger.cookie, { id: "wallet-that-never-existed" });
    expectError(foreign, 404);
    expectError(missing, 404);
    // Byte for byte: a body that differed would say which of the two ids is real.
    expect(foreign.body).toBe(missing.body);
    expect(foreign.json().error.key).toBe("wallet.not_found");
  });

  it("S5 — no credentials and a garbage token are both 401", async () => {
    const { wallet } = await fundedWallet("auth@example.com", [1_000]);
    expectError(await read(null, wallet), 401);
    expectError(await read("access_token=not-a-token", wallet), 401);
  });

  it("🔴 S6 — entries written while a client pages are neither skipped nor repeated (AC1)", async () => {
    const { customer, wallet } = await fundedWallet(
      "paging@example.com",
      [100, 200, 300, 400, 500],
    );

    const first = body(await read(customer.cookie, wallet, "?limit=2"));
    expect(first.items.map((e) => e.amountMinor)).toEqual([500, 400]);
    expect(first.limit).toBe(2);
    expect(first.nextCursor).toEqual(expect.any(String));

    // Two more land between the first page and the second.
    await creditWallet(app, admin.cookie, wallet.id, 600, "while paging");
    await creditWallet(app, admin.cookie, wallet.id, 700, "while paging");

    const second = body(
      await read(customer.cookie, wallet, `?limit=2&cursor=${first.nextCursor ?? ""}`),
    );
    const third = body(
      await read(customer.cookie, wallet, `?limit=2&cursor=${second.nextCursor ?? ""}`),
    );
    expect(second.items.map((e) => e.amountMinor)).toEqual([300, 200]);
    expect(third.items.map((e) => e.amountMinor)).toEqual([100]);
    expect(third.nextCursor).toBeNull();

    // The five that were there when the reading began: each once, in order.
    const read5 = [...first.items, ...second.items, ...third.items];
    expect(new Set(read5.map((e) => e.id)).size).toBe(5);
    // And the two that arrived are at the head of a fresh read, where new entries go.
    const fresh = body(await read(customer.cookie, wallet, "?limit=2"));
    expect(fresh.items.map((e) => e.amountMinor)).toEqual([700, 600]);
  });

  it("🔴 S7 — an entry whose transaction began early and wrote late is still the newest", async () => {
    const { customer, wallet } = await fundedWallet("late@example.com", [100, 200]);
    const first = body(await read(customer.cookie, wallet, "?limit=1"));
    expect(first.items.map((e) => e.amountMinor)).toEqual([200]);

    // Its time says it is the oldest entry of the wallet; it was written last.
    const { entry: late } = await walletRepo.appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 300,
      kind: "ADMIN_ADJUST",
    });
    await prisma.walletLedgerEntry.update({
      where: { id: late.id },
      data: { createdAt: new Date(Date.UTC(2020, 0, 1)) },
    });

    // A reader who has paged past the head never meets it below the cursor…
    const rest = body(
      await read(customer.cookie, wallet, `?limit=5&cursor=${first.nextCursor ?? ""}`),
    );
    expect(rest.items.map((e) => e.amountMinor)).toEqual([100]);
    // …because it is where a new entry belongs: first.
    const fresh = body(await read(customer.cookie, wallet));
    expect(fresh.items.map((e) => e.amountMinor)).toEqual([300, 200, 100]);
  });

  it("S8 — the page size is bounded, and a size out of bounds is refused, not clamped", async () => {
    const { customer, wallet } = await fundedWallet("bounds@example.com", [100, 200, 300]);
    expectValidationError(await read(customer.cookie, wallet, "?limit=0"), "limit");
    expectValidationError(await read(customer.cookie, wallet, "?limit=101"), "limit");
    expectValidationError(await read(customer.cookie, wallet, "?page=2"));

    // The largest size there is, and the answer says which size it used.
    const most = body(await read(customer.cookie, wallet, "?limit=100"));
    expect(most.limit).toBe(100);
    expect(most.items).toHaveLength(3);
  });

  it("🔴 S9 — a cursor that was not issued for this list is refused", async () => {
    const { customer, wallet } = await fundedWallet("cursor@example.com", [100, 200]);
    const garbage = await read(customer.cookie, wallet, "?cursor=not-a-cursor");
    expectError(garbage, 400);
    expect(garbage.json().error.key).toBe("pagination.invalid_cursor");

    // A well-formed one, signed for another list: its position means nothing here.
    const foreign = encodeCursor("some.other.list", { key: 1, id: "x" });
    const replayed = await read(customer.cookie, wallet, `?cursor=${foreign}`);
    expectError(replayed, 400);
    expect(replayed.json().error.key).toBe("pagination.invalid_cursor");
  });

  it("🔴 S10 — `kind` narrows the list, and a kind nobody declared is refused, not empty (AC4)", async () => {
    const { customer, wallet } = await fundedWallet("kind@example.com", [1_000, 2_000]);
    await walletRepo.appendEntry({
      walletId: wallet.id,
      direction: "DEBIT",
      amountMinor: 300,
      kind: "ORDER_PAYMENT",
      referenceType: "order",
      referenceId: "ord-1",
    });

    const adjustments = body(await read(customer.cookie, wallet, "?kind=ADMIN_ADJUST"));
    expect(adjustments.items.map((e) => e.amountMinor)).toEqual([2_000, 1_000]);
    // As a module declares it, in lower case, is the same kind.
    const payments = body(await read(customer.cookie, wallet, "?kind=order_payment"));
    expect(payments.items.map((e) => [e.kind, e.amountMinor])).toEqual([["ORDER_PAYMENT", 300]]);
    // Declared, and nothing of it here: that is an empty list.
    expect(body(await read(customer.cookie, wallet, "?kind=CASHBACK")).items).toEqual([]);

    const unknown = await read(customer.cookie, wallet, "?kind=NO_SUCH_KIND");
    expectError(unknown, 400);
    expect(unknown.json().error.key).toBe("wallet.unknown_kind");
  });

  it("S11 — `from` is inclusive, `to` is exclusive, and a range that ends before it begins is refused", async () => {
    const { customer, wallet } = await fundedWallet("range@example.com", [100, 200, 300, 400]);
    await spreadOverDays(wallet.id); // noon on 1, 2, 3 and 4 January

    const amounts = async (query: string) =>
      body(await read(customer.cookie, wallet, query)).items.map((e) => e.amountMinor);
    expect(await amounts(`?from=${day(2)}`)).toEqual([400, 300, 200]);
    expect(await amounts(`?to=${day(3)}`)).toEqual([200, 100]);
    expect(await amounts(`?from=${day(2)}&to=${day(4)}`)).toEqual([300, 200]);
    // The instant itself: an entry written exactly at `from` is in, exactly at `to` is out.
    const noon2 = new Date(Date.UTC(2026, 0, 2, 12)).toISOString();
    const noon3 = new Date(Date.UTC(2026, 0, 3, 12)).toISOString();
    expect(await amounts(`?from=${noon2}&to=${noon3}`)).toEqual([200]);

    const backwards = await read(customer.cookie, wallet, `?from=${day(4)}&to=${day(2)}`);
    expectError(backwards, 400);
    expect(backwards.json().error.key).toBe("wallet.invalid_range");
    expectValidationError(await read(customer.cookie, wallet, "?from=yesterday"), "from");
  });

  it("🔴 S12 — no credential material and no owner handle in the body, and it is not cached", async () => {
    const { customer, wallet } = await fundedWallet("pii@example.com", [1_000]);
    const res = await read(customer.cookie, wallet);
    expectNoPii(res.json());
    expect(res.body).not.toContain(customer.id);
    expect(res.body).not.toContain("pii@example.com");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("🔴 S13 — with the wallet feature off the statement 404s, and its entries survive", async () => {
    const { customer, wallet } = await fundedWallet("gate@example.com", [1_000]);
    await setFeature("wallet", false);
    expectError(await read(customer.cookie, wallet), 404);
    expect(await prisma.walletLedgerEntry.count({ where: { walletId: wallet.id } })).toBe(1);
  });
});

describe("GET /me/wallets/{id}/entries/{entryId} — one entry in full", () => {
  const read = (cookie: string | null, walletId: string, entryId: string) =>
    get(cookie, `/me/wallets/${walletId}/entries/${entryId}`);
  const entryOf = async (walletId: string) =>
    prisma.walletLedgerEntry.findFirstOrThrow({ where: { walletId }, orderBy: { code: "desc" } });

  it("S1 — the entry, as the list answers it", async () => {
    const { customer, wallet } = await fundedWallet("one@example.com", [1_000, 2_000]);
    const stored = await entryOf(wallet.id);

    const res = await read(customer.cookie, wallet.id, stored.id);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json()).toEqual({
      entry: {
        id: stored.id,
        code: stored.code,
        kind: "ADMIN_ADJUST",
        direction: "CREDIT",
        amountMinor: 2_000,
        balanceAfterMinor: 3_000,
        currencyCode: "EUR",
        createdAt: stored.createdAt.toISOString(),
        reference: null,
        reason: "credit 1",
      },
    });
  });

  it("S2 — a second input: a debit a module wrote, with its reference", async () => {
    const { customer, wallet } = await fundedWallet("two@example.com", [1_000]);
    const { entry } = await walletRepo.appendEntry({
      walletId: wallet.id,
      direction: "DEBIT",
      amountMinor: 400,
      kind: "ORDER_PAYMENT",
      referenceType: "order",
      referenceId: "ord-9",
      reason: "checkout",
    });

    const res = await read(customer.cookie, wallet.id, entry.id);
    expect(res.json().entry).toMatchObject({
      kind: "ORDER_PAYMENT",
      direction: "DEBIT",
      amountMinor: 400,
      balanceAfterMinor: 600,
      reference: { type: "order", id: "ord-9" },
      reason: "Paid at checkout",
    });
  });

  it("S2 — an entry about an order names it by its number, at both doors", async () => {
    const { customer, wallet } = await fundedWallet("label-one@example.com", [1_000]);
    const order = await makeOrder({ userId: customer.id });
    const { entry } = await walletRepo.appendEntry({
      walletId: wallet.id,
      direction: "DEBIT",
      amountMinor: 400,
      kind: "ORDER_PAYMENT",
      referenceType: "order",
      referenceId: order.id,
    });

    const mine = await read(customer.cookie, wallet.id, entry.id);
    expect(mine.json().entry.reference).toEqual({
      type: "order",
      id: order.id,
      label: order.orderNumber,
    });
    const staff = await get(admin.cookie, `/admin/wallets/${wallet.id}/entries/${entry.id}`);
    expect(staff.statusCode, staff.body.slice(0, 200)).toBe(200);
    expect(staff.json().entry.reference.label).toBe(order.orderNumber);
  });

  it("S3 — an entry id that does not exist in the wallet is a 404 of its own", async () => {
    const { customer, wallet } = await fundedWallet("none@example.com", [1_000]);
    const res = await read(customer.cookie, wallet.id, "entry-that-never-existed");
    expectError(res, 404);
    expect(res.json().error.key).toBe("wallet.entry_not_found");
  });

  it("🔴 S4 — somebody else's entry cannot be read through either wallet", async () => {
    const { wallet: theirs } = await fundedWallet("owner@example.com", [5_000]);
    const { customer: stranger, wallet: mine } = await fundedWallet("stranger@example.com", [1]);
    const foreign = await entryOf(theirs.id);

    // Through their wallet: the wallet is not found, as if it did not exist.
    const viaTheirs = await read(stranger.cookie, theirs.id, foreign.id);
    const viaNothing = await read(stranger.cookie, "wallet-that-never-existed", foreign.id);
    expectError(viaTheirs, 404);
    expect(viaTheirs.body).toBe(viaNothing.body);
    // Through my own: the entry is not one of this wallet's.
    const viaMine = await read(stranger.cookie, mine.id, foreign.id);
    expectError(viaMine, 404);
    expect(viaMine.json().error.key).toBe("wallet.entry_not_found");
    expect(viaMine.body).not.toContain("5000");
  });

  it("S5 — no credentials and a garbage token are both 401", async () => {
    const { wallet } = await fundedWallet("auth@example.com", [1_000]);
    const stored = await entryOf(wallet.id);
    expectError(await read(null, wallet.id, stored.id), 401);
    expectError(await read("access_token=not-a-token", wallet.id, stored.id), 401);
  });

  it("🔴 S6 — no credential material in the body, it is not cached, and the feature gates it", async () => {
    const { customer, wallet } = await fundedWallet("pii@example.com", [1_000]);
    const stored = await entryOf(wallet.id);
    const res = await read(customer.cookie, wallet.id, stored.id);
    expectNoPii(res.json());
    expect(res.body).not.toContain(customer.id);
    expect(res.headers["cache-control"]).toBe("no-store");

    await setFeature("wallet", false);
    expectError(await read(customer.cookie, wallet.id, stored.id), 404);
  });
});

describe("GET /me/wallets/{id}/summary — what a range adds up to", () => {
  const read = (cookie: string | null, wallet: Pick<WalletDto, "id">, query = "") =>
    get(cookie, `/me/wallets/${wallet.id}/summary${query}`);
  const body = (res: LightMyRequestResponse) => res.json() as SummaryBody;

  /** Four credits and two debits of two kinds, one a day from 1 January. */
  async function busyWallet(email: string) {
    const { customer, wallet } = await fundedWallet(email, [1_000, 2_000]);
    const write = (direction: "CREDIT" | "DEBIT", amountMinor: number, kind: string) =>
      walletRepo.appendEntry({ walletId: wallet.id, direction, amountMinor, kind });
    await write("DEBIT", 300, "ORDER_PAYMENT");
    await write("CREDIT", 50, "CASHBACK");
    await write("DEBIT", 700, "ORDER_PAYMENT");
    await write("CREDIT", 300, "ORDER_REFUND");
    await spreadOverDays(wallet.id); // noon on 1 … 6 January
    return { customer, wallet };
  }

  it("S1 — a wallet nothing was written to adds up to nothing", async () => {
    const customer = await makeCustomer(app, "empty@example.com");
    const wallet = await provisionWallet(app, customer);

    const res = await read(customer.cookie, wallet);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(body(res)).toEqual({
      walletId: wallet.id,
      currencyCode: "EUR",
      from: null,
      to: null,
      openingMinor: 0,
      closingMinor: 0,
      kinds: [],
    });
  });

  it("S2 — a second input: the whole ledger, by kind and direction, closing on the balance", async () => {
    const { customer, wallet } = await busyWallet("whole@example.com");

    const summary = body(await read(customer.cookie, wallet));
    expect(summary.kinds).toEqual([
      { kind: "ADMIN_ADJUST", direction: "CREDIT", count: 2, totalMinor: 3_000 },
      { kind: "CASHBACK", direction: "CREDIT", count: 1, totalMinor: 50 },
      { kind: "ORDER_PAYMENT", direction: "DEBIT", count: 2, totalMinor: 1_000 },
      { kind: "ORDER_REFUND", direction: "CREDIT", count: 1, totalMinor: 300 },
    ]);
    expect(summary.openingMinor).toBe(0);
    expect(summary.closingMinor).toBe(2_350);
    const detail = (
      await get(customer.cookie, `/me/wallets/${wallet.id}`)
    ).json() as WalletDetailBody;
    expect(summary.closingMinor).toBe(detail.wallet.balanceMinor);
  });

  it("🔴 S3 — a range's totals are those of the entries the list answers for it (AC3)", async () => {
    const { customer, wallet } = await busyWallet("range@example.com");
    // 3, 4 and 5 January: a payment, the cashback, a payment.
    const range = `from=${day(3)}&to=${day(6)}`;

    const summary = body(await read(customer.cookie, wallet, `?${range}`));
    expect(summary).toMatchObject({ from: day(3), to: day(6) });
    expect(summary.kinds).toEqual([
      { kind: "CASHBACK", direction: "CREDIT", count: 1, totalMinor: 50 },
      { kind: "ORDER_PAYMENT", direction: "DEBIT", count: 2, totalMinor: 1_000 },
    ]);
    // What was there before it, and what is there after.
    expect(summary.openingMinor).toBe(3_000);
    expect(summary.closingMinor).toBe(2_050);

    // The list, asked the same question kind by kind, adds up to the same.
    for (const row of summary.kinds) {
      const listed = (
        await get(customer.cookie, `/me/wallets/${wallet.id}/entries?${range}&kind=${row.kind}`)
      ).json() as EntriesBody;
      expect(listed.items).toHaveLength(row.count);
      expect(listed.items.reduce((sum, e) => sum + e.amountMinor, 0)).toBe(row.totalMinor);
      expect(listed.items.every((e) => e.direction === row.direction)).toBe(true);
    }
    // And the range moves the balance by exactly its credits less its debits.
    const moved = summary.kinds.reduce(
      (sum, row) => sum + (row.direction === "CREDIT" ? row.totalMinor : -row.totalMinor),
      0,
    );
    expect(summary.closingMinor - summary.openingMinor).toBe(moved);
  });

  it("S4 — a range that ends before it begins, and a date that is not one, are refused", async () => {
    const { customer, wallet } = await busyWallet("bad@example.com");
    const backwards = await read(customer.cookie, wallet, `?from=${day(5)}&to=${day(2)}`);
    expectError(backwards, 400);
    expect(backwards.json().error.key).toBe("wallet.invalid_range");
    expectValidationError(await read(customer.cookie, wallet, "?to=tomorrow"), "to");
    expectValidationError(await read(customer.cookie, wallet, "?kind=CASHBACK"));
  });

  it("🔴 S5 — another customer's wallet is a 404, identical to one that does not exist", async () => {
    const { wallet } = await busyWallet("owner@example.com");
    const stranger = await makeCustomer(app, "stranger@example.com");
    const foreign = await read(stranger.cookie, wallet);
    const missing = await read(stranger.cookie, { id: "wallet-that-never-existed" });
    expectError(foreign, 404);
    expect(foreign.body).toBe(missing.body);
  });

  it("S6 — no credentials and a garbage token are both 401", async () => {
    const { wallet } = await busyWallet("auth@example.com");
    expectError(await read(null, wallet), 401);
    expectError(await read("access_token=not-a-token", wallet), 401);
  });

  it("🔴 S7 — no credential material in the body, it is not cached, and the feature gates it", async () => {
    const { customer, wallet } = await busyWallet("pii@example.com");
    const res = await read(customer.cookie, wallet);
    expectNoPii(res.json());
    expect(res.body).not.toContain(customer.id);
    expect(res.headers["cache-control"]).toBe("no-store");

    await setFeature("wallet", false);
    expectError(await read(customer.cookie, wallet), 404);
  });
});

describe("GET /me/wallets/{id} — what is spendable, with money held (T80.4 AC6)", () => {
  it("S13 — `availableMinor` is the balance less an active hold, and the balance is unchanged", async () => {
    const { customer, wallet } = await fundedWallet("held@example.com", [5_000]);
    await walletRepo.placeHold({ walletId: wallet.id, amountMinor: 1_200, kind: "ORDER_PAYMENT" });

    const detail = (
      await get(customer.cookie, `/me/wallets/${wallet.id}`)
    ).json() as WalletDetailBody;
    expect(detail.wallet).toMatchObject({
      balanceMinor: 5_000,
      heldMinor: 1_200,
      availableMinor: 3_800,
    });
  });
});

describe("an entry's reason, in the reader's language", () => {
  /** What the ledger holds for each movement the system made: rows written before are these. */
  const SYSTEM = [
    ["CREDIT", 9_000, "DEPOSIT", "wallet top-up", "شارژ کیف پول", "Wallet top-up"],
    ["DEBIT", 100, "DEPOSIT_REVERSAL", "top-up refunded", "بازپرداخت شارژ", "Top-up refunded"],
    [
      "DEBIT",
      200,
      "TRANSFER",
      "wallet transfer",
      "انتقال بین کیف پول‌ها",
      "Transfer between wallets",
    ],
    [
      "DEBIT",
      300,
      "TRANSFER",
      "wallet conversion",
      "تبدیل ارز بین کیف پول‌ها",
      "Conversion between wallets",
    ],
    ["CREDIT", 400, "ACCOUNT_MERGE_IN", "account merge", "ادغام حساب‌ها", "Accounts merged"],
    ["DEBIT", 500, "ORDER_PAYMENT", "checkout", "پرداخت هنگام تسویه‌حساب", "Paid at checkout"],
  ] as const;

  async function statement() {
    const customer = await makeCustomer(app, "reasons@example.com");
    const wallet = await provisionWallet(app, customer);
    for (const [direction, amountMinor, kind, reason] of SYSTEM) {
      await walletRepo.appendEntry({ walletId: wallet.id, direction, amountMinor, kind, reason });
    }
    // An operator's own words, one of which the system uses too.
    for (const words of ["Sorry for the delay", "wallet transfer"]) {
      const res = await creditWallet(app, admin.cookie, wallet.id, 50, words);
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    }
    return { customer, wallet };
  }
  const reasonsAt = async (cookie: string, url: string, locale: string) => {
    const res = await app.inject({
      method: "GET",
      url,
      headers: { cookie, "accept-language": locale },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const body = res.json() as { items?: EntryDto[]; entries?: EntryDto[] };
    return (body.items ?? body.entries ?? []).map((entry) => entry.reason).toReversed();
  };

  it("🔴 the system's words are told in Persian or English, at both doors; a person's are theirs", async () => {
    const { customer, wallet } = await statement();
    const persian = [...SYSTEM.map((row) => row[4]), "Sorry for the delay", "wallet transfer"];
    const english = [...SYSTEM.map((row) => row[5]), "Sorry for the delay", "wallet transfer"];
    for (const [cookie, base] of [
      [customer.cookie, `/me/wallets/${wallet.id}`],
      [admin.cookie, `/admin/wallets/${wallet.id}`],
    ] as const) {
      for (const url of [base, `${base}/entries`]) {
        expect(await reasonsAt(cookie, url, "fa"), url).toEqual(persian);
        expect(await reasonsAt(cookie, url, "en"), url).toEqual(english);
      }
    }
    // The ledger is not rewritten: it keeps the words it was given.
    const rows = await prisma.walletLedgerEntry.findMany({
      where: { walletId: wallet.id },
      orderBy: { code: "asc" },
    });
    expect(rows.slice(0, SYSTEM.length).map((row) => row.reason)).toEqual(
      SYSTEM.map((row) => row[3]),
    );
  });

  it("one entry tells its reason as the list does, at both doors", async () => {
    const { customer, wallet } = await statement();
    const topUp = await prisma.walletLedgerEntry.findFirstOrThrow({
      where: { walletId: wallet.id, kindKey: "DEPOSIT" },
    });
    for (const [cookie, door] of [
      [customer.cookie, "me"],
      [admin.cookie, "admin"],
    ] as const) {
      const res = await app.inject({
        method: "GET",
        url: `/${door}/wallets/${wallet.id}/entries/${topUp.id}`,
        headers: { cookie, "accept-language": "fa" },
      });
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      expect((res.json() as { entry: EntryDto }).entry.reason).toBe("شارژ کیف پول");
    }
  });
});
