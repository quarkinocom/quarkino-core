import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectNoPii, expectValidationError } from "../../helpers/contract.js";
import { expectPersisted } from "../../helpers/round-trip.js";
import type { WalletDetailBody, WalletListBody } from "./_fixtures.js";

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

/**
 * The customer's own wallets (M30 T30.19, #588).
 *
 * ## 🔴 Two different 404s, and telling them apart is the whole job
 *
 * The `wallet` feature ships `defaultEnabled: false`, so the entire surface
 * 404s when the module is off — and a wallet belonging to somebody else ALSO
 * 404s. Those are the same status code for opposite reasons, and a fixture that
 * forgets to turn the feature on produces a green ownership test that proves
 * nothing at all.
 *
 * Every fixture here enables the feature explicitly, and S12 asserts the
 * feature-off 404 separately so the two are never the same assertion. This is
 * the trap the area invites and it is worth stating before the table.
 *
 * ## A 404 is the right refusal for somebody else's wallet
 *
 * Not a 403. A wallet id is opaque and would have to be guessed, so telling a
 * caller "this exists but is not yours" hands them a confirmed id for free.
 * `getWalletForCustomer` refuses on `summary.wallet.ownerUserId !== userId`
 * with the same `wallet.not_found` a missing wallet gets.
 *
 * ## Wallets are provisioned by READING
 *
 * There is no create endpoint for a customer. `listWalletsForCustomer` calls
 * `provisionWalletsForUser` first, so a customer who has never had a wallet
 * gets their default one by looking. S1 asserts the row appears, because a
 * response that lists a wallet nothing persisted would be a customer with a
 * balance that vanishes on the next request.
 *
 * That also means the feature gate has a side effect worth pinning: while the
 * module is off nothing is provisioned at all (S12).
 */
describe("GET /me/wallets/ — the customer's wallets", () => {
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

  const body = (res: { json: () => unknown }) => res.json() as WalletListBody;
  const list = (cookie: string, query = "") =>
    app.inject({ method: "GET", url: `/me/wallets${query}`, headers: { cookie } });

  it("S1 — a customer who has never had a wallet is given one by reading", async () => {
    const customer = await makeCustomer(app, "first@example.com");
    const res = await list(customer.cookie);

    expect(res.statusCode).toBe(200);
    const { wallets, total, page, pageSize } = body(res);
    expect(wallets).toHaveLength(1);
    expect(wallets[0]).toMatchObject({
      currencyCode: "EUR",
      isDefault: true,
      balanceMinor: 0,
      availableMinor: 0,
      status: "ACTIVE",
    });
    expect({ total, page, pageSize }).toMatchObject({ total: 1, page: 1 });

    // Round-trip: the wallet the response describes is a row that exists and
    // belongs to this customer.
    await expectPersisted(
      "wallet",
      { id: wallets[0]!.id },
      { ownerUserId: customer.id, isDefault: true, balanceMinor: 0 },
    );
  });

  it("S2 — a second, different input: a wallet carrying a balance reports it three ways", async () => {
    const admin = await makeAdmin(app);
    const customer = await makeCustomer(app, "funded@example.com");
    const wallet = await provisionWallet(app, customer);
    expect((await creditWallet(app, admin.cookie, wallet.id, 25_000)).statusCode).toBe(200);

    const [row] = body(await list(customer.cookie)).wallets;
    // balance / settled / available are three different questions and a
    // storefront spends the third. With nothing held they agree, and that
    // agreement is what makes a later divergence meaningful.
    expect(row).toMatchObject({
      balanceMinor: 25_000,
      settledMinor: 25_000,
      heldMinor: 0,
      availableMinor: 25_000,
    });
    await expectPersisted("wallet", { id: wallet.id }, { balanceMinor: 25_000 });
  });

  it("🔴 S3 — one customer's list never contains another customer's wallet", async () => {
    const mine = await makeCustomer(app, "mine@example.com");
    const theirs = await makeCustomer(app, "theirs@example.com");
    const myWallet = await provisionWallet(app, mine);
    const theirWallet = await provisionWallet(app, theirs);
    expect(myWallet.id).not.toBe(theirWallet.id);

    const ids = body(await list(mine.cookie)).wallets.map((w) => w.id);
    expect(ids).toEqual([myWallet.id]);
    expect(ids).not.toContain(theirWallet.id);
    expect(body(await list(mine.cookie)).total).toBe(1);
  });

  it("S4 — no credentials and a garbage token are both 401", async () => {
    expectError(await app.inject({ method: "GET", url: "/me/wallets" }), 401);
    expectError(await list("access_token=not.a.real.token"), 401);
  });

  it("S5 — pagination bounds are refused, not clamped silently", async () => {
    const customer = await makeCustomer(app, "pages@example.com");
    await provisionWallet(app, customer);

    expectValidationError(await list(customer.cookie, "?page=0"), "page");
    expectValidationError(await list(customer.cookie, "?pageSize=0"), "pageSize");
    expectValidationError(await list(customer.cookie, "?pageSize=100000"), "pageSize");
  });

  it("S6 — a page beyond the end is an empty page, not an error", async () => {
    const customer = await makeCustomer(app, "beyond@example.com");
    await provisionWallet(app, customer);

    const res = await list(customer.cookie, "?page=9999");
    expect(res.statusCode).toBe(200);
    const { wallets, total, page } = body(res);
    // The empty set still reports the real total, so a pager can recover.
    expect(wallets).toEqual([]);
    expect(total).toBe(1);
    expect(page).toBe(9999);
  });

  it("🔴 S7 — nothing about another customer, and no credential material, is in the body", async () => {
    const customer = await makeCustomer(app, "clean@example.com");
    await provisionWallet(app, customer);

    const res = await list(customer.cookie);
    expectNoPii(res.json());
    // A wallet row carries its owner in the database. The DTO must not carry it
    // onto the wire — the customer knows who they are, and an owner id is a
    // handle for somebody else's row.
    expect(res.body).not.toContain("ownerUserId");
    expect(res.body).not.toContain(customer.id);
  });

  it("S8 — a wallet list is private and must not be cached", async () => {
    const customer = await makeCustomer(app, "nocache@example.com");
    const res = await list(customer.cookie);
    expect(res.headers["cache-control"]).toContain("no-store");
  });

  it("🔴 S9 — with the wallet feature off the surface 404s and provisions nothing", async () => {
    const customer = await makeCustomer(app, "gated@example.com");
    await setFeature("wallet", false);

    expectError(await list(customer.cookie), 404);
    // The gate runs before the handler, so the auto-provision never happens.
    // A wallet minted while the module is off would outlive the toggle.
    expect(await prisma.wallet.count()).toBe(0);
  });
});

describe("GET /me/wallets/{id} — one wallet and its history", () => {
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

  const body = (res: { json: () => unknown }) => res.json() as WalletDetailBody;
  const read = (cookie: string, id: string, query = "") =>
    app.inject({ method: "GET", url: `/me/wallets/${id}${query}`, headers: { cookie } });

  /** A funded wallet with `n` ledger entries, credited through the admin door. */
  async function fundedWallet(email: string, credits: number[]) {
    const admin = await makeAdmin(app, `admin-${email}`);
    const customer = await makeCustomer(app, email);
    const wallet = await provisionWallet(app, customer);
    for (const [i, amount] of credits.entries()) {
      const res = await creditWallet(app, admin.cookie, wallet.id, amount, `credit ${i}`);
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    }
    return { customer, wallet, admin };
  }

  it("S1 — a wallet with no history reads as an empty ledger, not an error", async () => {
    const customer = await makeCustomer(app, "empty@example.com");
    const wallet = await provisionWallet(app, customer);

    const res = await read(customer.cookie, wallet.id);
    expect(res.statusCode).toBe(200);
    const detail = body(res);
    expect(detail.wallet.id).toBe(wallet.id);
    expect(detail.entries).toEqual([]);
    expect(detail.total).toBe(0);
  });

  it("S2 — a second, different input: a wallet with entries, newest first", async () => {
    const { customer, wallet } = await fundedWallet("hist@example.com", [1_000, 2_000, 3_000]);

    const detail = body(await read(customer.cookie, wallet.id));
    expect(detail.entries).toHaveLength(3);
    expect(detail.total).toBe(3);
    expect(detail.wallet.balanceMinor).toBe(6_000);
    // Default sort is `-createdAt`: the most recent credit leads.
    expect(detail.entries[0]?.amountMinor).toBe(3_000);
    expect(detail.entries.every((e) => e.direction === "CREDIT")).toBe(true);
    // The ledger is the source of truth the balance is derived from.
    expect(await prisma.walletLedgerEntry.count({ where: { walletId: wallet.id } })).toBe(3);
  });

  it("🔴 S3 — another customer's wallet id is a 404, identical to one that does not exist", async () => {
    const { wallet } = await fundedWallet("owner@example.com", [5_000]);
    const stranger = await makeCustomer(app, "stranger@example.com");

    const foreign = await read(stranger.cookie, wallet.id);
    const missing = await read(stranger.cookie, "wallet-that-never-existed");

    // 🔴 Both 404, and both carry the same code. A 403 on the first would
    // confirm the id is real to somebody who had to guess it.
    expectError(foreign, 404);
    expectError(missing, 404);
    expect(foreign.json()).toEqual(missing.json());
    // The refusal read nothing: the balance is untouched and still the owner's.
    await expectPersisted("wallet", { id: wallet.id }, { balanceMinor: 5_000 });
  });

  it("S4 — no credentials and a garbage token are both 401", async () => {
    const { wallet } = await fundedWallet("auth@example.com", [1_000]);
    expectError(await app.inject({ method: "GET", url: `/me/wallets/${wallet.id}` }), 401);
    expectError(await read("access_token=rubbish", wallet.id), 401);
  });

  it("S5 — history pagination bounds are refused", async () => {
    const { customer, wallet } = await fundedWallet("bounds@example.com", [1_000]);
    expectValidationError(await read(customer.cookie, wallet.id, "?page=0"), "page");
    expectValidationError(await read(customer.cookie, wallet.id, "?pageSize=0"), "pageSize");
  });

  it("S6 — the history pages, and a page beyond the end is empty with the real total", async () => {
    const { customer, wallet } = await fundedWallet("paged@example.com", [1_000, 2_000, 3_000]);

    const firstPage = body(await read(customer.cookie, wallet.id, "?page=1&pageSize=2"));
    expect(firstPage.entries).toHaveLength(2);
    expect(firstPage.total).toBe(3);

    const past = body(await read(customer.cookie, wallet.id, "?page=99&pageSize=2"));
    expect(past.entries).toEqual([]);
    expect(past.total).toBe(3);
  });

  it("S7 — the history sorts by the declared column, both ways", async () => {
    const { customer, wallet } = await fundedWallet("sorted@example.com", [1_000, 2_000, 3_000]);

    const asc = body(await read(customer.cookie, wallet.id, "?sort=createdAt"));
    const desc = body(await read(customer.cookie, wallet.id, "?sort=-createdAt"));
    expect(asc.entries.map((e) => e.id)).toEqual([...desc.entries.map((e) => e.id)].reverse());
  });

  it("🔴 S8 — a filtered history narrows the rows AND the total (#855)", async () => {
    const { customer, wallet } = await fundedWallet("filtered@example.com", [1_000, 2_000, 3_000]);

    const unfiltered = body(await read(customer.cookie, wallet.id));
    expect(unfiltered.entries).toHaveLength(3);
    expect(unfiltered.total).toBe(3);

    // Every entry was written today, so a `createdFrom` in 2030 excludes all of
    // them. The rows agree; the total does not.
    const filtered = body(await read(customer.cookie, wallet.id, "?createdFrom=2030-01-01"));
    expect(filtered.entries, "the filter did not reach the rows").toEqual([]);

    // 🔴 INVERTED (#855). `countWalletEntries(walletId)` took no filter
    // parameter at all, so the count was of the whole ledger while the rows
    // were of the filtered set, and a pager built on it offered pages that were
    // all empty. The repository now answers both from one `where`.
    expect(filtered.total).toBe(0);
  });

  it("🔴 S8b — a filter that keeps SOME rows: the total is the filtered count", async () => {
    // The assertion above is satisfied by `total: 0` for any reason, including
    // a count that broke entirely. This is the case that can only pass if the
    // total is genuinely the narrowed one: three entries, a boundary that keeps
    // exactly one.
    const { customer, wallet } = await fundedWallet("narrowed@example.com", [1_000, 2_000, 3_000]);
    const entries = await prisma.walletLedgerEntry.findMany({
      where: { walletId: wallet.id },
      orderBy: { createdAt: "asc" },
    });
    expect(entries).toHaveLength(3);

    // Move two of them into the past so a `createdFrom` can separate them.
    const longAgo = new Date("2020-01-01T00:00:00.000Z");
    await prisma.walletLedgerEntry.updateMany({
      where: { id: { in: [entries[0]!.id, entries[1]!.id] } },
      data: { createdAt: longAgo },
    });

    const narrowed = body(await read(customer.cookie, wallet.id, "?createdFrom=2021-01-01"));
    expect(narrowed.entries).toHaveLength(1);
    expect(narrowed.total, "the total counts the same set the rows were drawn from").toBe(1);

    // And the pager agrees: there is no second page to offer.
    const page2 = body(await read(customer.cookie, wallet.id, "?createdFrom=2021-01-01&page=2"));
    expect(page2.entries).toEqual([]);
    expect(page2.total).toBe(1);
  });

  it("🔴 S9 — no credential material and no owner handle in the body", async () => {
    const { customer, wallet } = await fundedWallet("pii@example.com", [1_000]);
    const res = await read(customer.cookie, wallet.id);
    expectNoPii(res.json());
    expect(res.body).not.toContain("ownerUserId");
    expect(res.body).not.toContain(customer.id);
  });

  it("S10 — a wallet detail is private and must not be cached", async () => {
    const { customer, wallet } = await fundedWallet("nocache2@example.com", [1_000]);
    const res = await read(customer.cookie, wallet.id);
    expect(res.headers["cache-control"]).toContain("no-store");
  });

  it("🔴 S11 — with the wallet feature off, the detail 404s too", async () => {
    const { customer, wallet } = await fundedWallet("gated2@example.com", [1_000]);
    await setFeature("wallet", false);

    expectError(await read(customer.cookie, wallet.id), 404);
    // The wallet and its ledger survive the toggle — turning the module off
    // hides the surface, it does not destroy the money.
    await expectPersisted("wallet", { id: wallet.id }, { balanceMinor: 1_000 });
    expect(await prisma.walletLedgerEntry.count({ where: { walletId: wallet.id } })).toBe(1);
  });

  it("🔴 S12 — the customer's door reports drift on the same terms the admin's does (#943)", async () => {
    // 🔴 AC4 of #943 asks explicitly what the CUSTOMER read should do, and the
    // answer is: the same thing. Not because a customer can act on it, but
    // because `balanceMinor` and `settledMinor` were ALREADY both on this
    // response — every client could already compute the disagreement, and none
    // was told it was one. Withholding a conclusion whose two premises are both
    // published is not discretion, it is just a client-side reimplementation
    // waiting to be written differently by each caller.
    //
    // What protects the customer is elsewhere and is asserted here too:
    // `availableMinor` is settled − held, so a counter that overstates buys
    // nothing. Whether a storefront renders the flag is the storefront's call.
    const { customer, wallet } = await fundedWallet("drifted@example.com", [1_000]);
    await prisma.wallet.update({ where: { id: wallet.id }, data: { balanceMinor: 999_999 } });

    const w = body(await read(customer.cookie, wallet.id)).wallet;
    expect(w.balanceMinor).toBe(999_999);
    expect(w.settledMinor).toBe(1_000);
    expect(w.drifted).toBe(true);
    expect(w.driftMinor).toBe(998_999);
    expect(w.availableMinor, "spendable money follows the ledger, never the counter").toBe(1_000);
  });

  it("S12b — an undrifted wallet on the customer's door says so", async () => {
    const { customer, wallet } = await fundedWallet("undrifted@example.com", [1_000]);
    const w = body(await read(customer.cookie, wallet.id)).wallet;
    expect(w.drifted).toBe(false);
    expect(w.driftMinor).toBe(0);
  });
});
