import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Capability } from "../../../src/services/authz/capabilities.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const mockStripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test_123"),
  refundPaymentIntent: vi.fn(),
  constructWebhookEvent: vi.fn(),
}));
vi.mock("../../../src/lib/stripe/stripe.js", () => mockStripe);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn, asUser } =
  await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectPersisted, expectRowCount } = await import("../../helpers/round-trip.js");
const { shippingFixture } = await import("../../fixtures/shipping.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");
const walletRepo = await import("../../../src/repositories/wallet/wallet.repository.js");

/**
 * Admin wallets, through the API (M30 T30.51, #620).
 *
 * Six staff endpoints over store credit: open a wallet, list and read one with its history,
 * freeze or reactivate it, adjust it, and the one-off backfill. A manual adjustment CREATES MONEY,
 * which is why the acceptance criteria are mostly about who may do it and what is recorded.
 *
 * Existing coverage, referenced rather than repeated:
 *
 * - `test/integration/wallet-admin.test.ts` — opening a named wallet and reading it with history,
 *   freeze/reactivate being audited, the backfill, and the 403 without `users:manage`.
 * - `test/integration/wallet-surface.test.ts` — the customer surface, auto-provisioning, the
 *   feature gate on `/me/wallets`, an adjust with no reason refused, and a debit beyond the
 *   balance refused with the balance staying non-negative.
 * - `test/integration/wallet-checkout.test.ts` — paying with store credit: partial and full
 *   coverage, two concurrent checkouts on one balance, refunds, cashback, wrong currency.
 *
 * What this file adds is the endpoint contract those do not reach, and the four acceptance
 * criteria that are about this bundle specifically. Note that **the frozen-wallet-at-checkout case
 * is in none of them** — the checkout suite has no frozen scenario at all — so AC2 is proved here
 * by driving a real `POST /checkout`, which is what the criterion asks for.
 *
 * Two structural facts shape the scenarios:
 *
 * - **These endpoints are gated on the `users` resource**, not a wallet or finance capability.
 *   `users.list` / `users.create` / `users.view`. So administering user accounts confers the
 *   ability to create money, which is worth knowing when reading the `forbidden` scenarios.
 * - **The balance has two sources**: the `Wallet.balanceMinor` counter and the ledger it is
 *   supposed to equal. The repository guards their agreement on every write. The reads do not.
 *
 * Two findings are pinned here:
 *
 * - 🔴 **#942** an admin can credit their own wallet; AC1's self-credit refusal does not exist.
 * - 🔴 **#943** the admin reads display the materialised counter, so a drifted balance is shown
 *   rather than surfaced, which is the opposite of AC5.
 */

let app: FastifyInstance;
let cookie: string;
let adminId: string;
let pickupMethodId: string;
let seq = 0;
const unique = () => `${(seq += 1)}${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

async function enableWallet() {
  await prisma.featureFlag.upsert({
    where: { key: "wallet" },
    update: { enabled: true },
    create: { key: "wallet", enabled: true },
  });
  await bustFeatureStatesCache();
}

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  fakeRedis.store.clear();
  vi.clearAllMocks();
  mockStripe.createPaymentIntent.mockResolvedValue({
    id: "pi_1",
    clientSecret: "cs_secret_1",
    status: "requires_payment_method",
  });
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: true } });
  pickupMethodId = (await shippingFixture()).methods.pickup;
  await enableWallet();
  // `wallet_adjust:manage` beside `users:manage` (#942): minting store credit is
  // its own grant now, and `users:manage` no longer reaches the adjust route.
  // The scenario at the end of the adjust block is the one that proves it.
  const actor = await asAdmin(app, ["users:manage", "wallet_adjust:manage"]);
  cookie = actor.cookie;
  adminId = actor.id;
});

// A sentinel, not `undefined`: a default parameter applies when the argument IS undefined, so
// passing `undefined` for "no cookie" would silently send the admin's and every 401 would pass.
const GUEST = Symbol("guest");
type Actor = string | typeof GUEST;

function request(method: string, url: string, payload?: unknown, actor: Actor | "" = "") {
  return app.inject({
    method: method as "GET",
    url,
    ...(actor === GUEST ? {} : { headers: { cookie: actor === "" ? cookie : (actor as string) } }),
    ...(payload !== undefined ? { payload } : {}),
  } as never);
}
const get = (url: string, actor: Actor | "" = "") => request("GET", url, undefined, actor);
const post = (url: string, body: unknown, actor: Actor | "" = "") =>
  request("POST", url, body, actor);

/** Open a wallet through the API and hand back its id. */
async function openWallet(ownerUserId: string, over: Record<string, unknown> = {}) {
  const res = await post("/admin/wallets/", {
    ownerUserId,
    currencyCode: "EUR",
    title: "Store credit",
    code: `w${unique()}`,
    ...over,
  });
  expect(res.statusCode, `wallet fixture failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().wallet as { id: string; code: string };
}

async function expectGuarded(
  method: string,
  url: string,
  payload: unknown,
  weakCapabilities: readonly Capability[] = ["coupons:manage"],
) {
  const weak = await asAdminWithCapability(app, weakCapabilities);
  const customer = await asUser(app);
  expectError(await request(method, url, payload, GUEST), 401, "UNAUTHORIZED");
  expectError(await request(method, url, payload, weak.cookie), 403, "FORBIDDEN");
  expectError(await request(method, url, payload, customer.cookie), 403, "FORBIDDEN");
}

// ---------------------------------------------------------------------------
describe("POST /admin/wallets/ — opening a named wallet", () => {
  it("S1 creates it and persists the owner, currency and code", async () => {
    const customer = await asUser(app);
    const code = `bonus${unique()}`;

    const res = await post("/admin/wallets/", {
      ownerUserId: customer.id,
      currencyCode: "EUR",
      title: "Bonus wallet",
      code,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().wallet).toMatchObject({ code, currencyCode: "EUR", status: "ACTIVE" });
    await expectPersisted(
      "wallet",
      { code },
      { ownerUserId: customer.id, currencyCode: "EUR", balanceMinor: 0 },
    );
  });

  it("S2 refuses malformed bodies with 400, naming the field", async () => {
    const customer = await asUser(app);
    const ok = { ownerUserId: customer.id, currencyCode: "EUR", title: "T", code: `c${unique()}` };
    expectValidationError(
      await post("/admin/wallets/", { ...ok, ownerUserId: undefined }),
      "ownerUserId",
    );
    expectValidationError(
      await post("/admin/wallets/", { ...ok, currencyCode: undefined }),
      "currencyCode",
    );
    expectValidationError(await post("/admin/wallets/", { ...ok, title: "" }), "title");
    expectValidationError(await post("/admin/wallets/", { ...ok, stray: 1 }), "stray");
    await expectRowCount("wallet", {}, 0);
  });

  it("S3 writes one audit row naming the admin and the wallet", async () => {
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);

    const rows = await prisma.auditLog.findMany({ where: { action: "wallet.create" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: adminId, targetId: wallet.id });
  });

  it("S4 refuses a guest, an admin without users:manage and a customer", async () => {
    const customer = await asUser(app);
    await expectGuarded("POST", "/admin/wallets/", {
      ownerUserId: customer.id,
      currencyCode: "EUR",
      title: "T",
      code: `c${unique()}`,
    });
    await expectRowCount("wallet", {}, 0);
  });
});

// ---------------------------------------------------------------------------
describe("GET /admin/wallets/ — a customer's wallets", () => {
  it("S1 lists the wallets of the requested customer only", async () => {
    const one = await asUser(app);
    const two = await asUser(app);
    await openWallet(one.id);
    await openWallet(one.id);
    await openWallet(two.id);

    const res = await get(`/admin/wallets/?userId=${one.id}`);
    expect(res.statusCode).toBe(200);
    // The two opened; the read provisions nothing (S2, F-536). The scoping is the point: a list
    // keyed on a query parameter must not leak a neighbour's row, and `two` has wallets too.
    expect(res.json().wallets).toHaveLength(2);
    await expectRowCount("wallet", { ownerUserId: two.id }, 1);
    for (const w of res.json().wallets as { ownerUserId?: string }[]) {
      if (w.ownerUserId !== undefined) expect(w.ownerUserId).toBe(one.id);
    }
  });

  it("S2 🔴 reading a customer's wallets writes nothing (F-536)", async () => {
    const customer = await asUser(app);
    await expectRowCount("wallet", { ownerUserId: customer.id }, 0);

    const res = await get(`/admin/wallets/?userId=${customer.id}`);

    // An operator who may only LIST must not write. The customer's own read still provisions
    // their wallets; the staff read shows what is there, which for a customer who never
    // opened one is nothing.
    expect(res.statusCode).toBe(200);
    expect(res.json().wallets).toEqual([]);
    await expectRowCount("wallet", { ownerUserId: customer.id }, 0);
  });

  it("S3 without a userId, every wallet of the instance, each with whose it is (#222)", async () => {
    const one = await asUser(app);
    const two = await asUser(app);
    const nobody = await asUser(app);
    const mine = await openWallet(one.id);
    const theirs = await openWallet(two.id);
    await post(`/admin/wallets/${mine.id}/adjust`, {
      direction: "CREDIT",
      amountMinor: 5000,
      reason: "goodwill",
    });
    await prisma.walletHold.create({
      data: { walletId: mine.id, amountMinor: 1200, status: "ACTIVE" },
    });

    const res = await get("/admin/wallets/");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { wallets: Record<string, unknown>[]; total: number };
    expect(body.total).toBe(2);
    const row = (id: string) => body.wallets.find((w) => w.id === id);
    expect(row(mine.id)).toMatchObject({
      userId: one.id,
      user: { id: one.id, deleted: false },
      settledMinor: 5000,
      heldMinor: 1200,
      availableMinor: 3800,
      drifted: false,
    });
    expect(row(theirs.id)).toMatchObject({ userId: two.id, settledMinor: 0, heldMinor: 0 });
    // The page's figures are the detail's: one rule, read in one batch and one by one.
    const detail = (await get(`/admin/wallets/${mine.id}`)).json().wallet;
    expect(row(mine.id)).toMatchObject(detail);
    // Reading everybody opens nobody's wallet.
    await expectRowCount("wallet", { ownerUserId: nobody.id }, 0);
    expect((await get("/admin/wallets/?pageSize=1&page=2")).json()).toMatchObject({ total: 2 });
  });

  it("S8 🔴 every wallet is for whoever speaks for the instance: one organisation's operator is 403 (#222)", async () => {
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    const organization = await prisma.organization.create({
      data: { key: `org${unique()}`, name: "Tenant" },
    });
    const as = async (capability: "users:manage" | "users:manage@all_orgs", query: string) => {
      const { headers } = await asOperatorIn(app, organization, [capability]);
      return app.inject({ method: "GET", url: `/admin/wallets/${query}`, headers });
    };

    for (const query of ["", "?pageSize=1", `?userId=${customer.id}`]) {
      const refused = await as("users:manage", query);
      expect(expectError(refused, 403, "FORBIDDEN").key).toBe("wallet.instance_only");
      expect(Object.keys(refused.json())).toEqual(["error"]);
      expect(refused.body).not.toContain(wallet.id);
    }
    // The instance's own team, and a grant that reaches every organisation.
    for (const served of [await get("/admin/wallets/"), await as("users:manage@all_orgs", "")]) {
      expect(served.statusCode, served.body).toBe(200);
      expect(served.json().wallets.map((w: { id: string }) => w.id)).toEqual([wallet.id]);
    }
  });

  it("S4 🔴 the list reports the drift the detail reports (AC2, #943)", async () => {
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    await post(`/admin/wallets/${wallet.id}/adjust`, {
      direction: "CREDIT",
      amountMinor: 5000,
      reason: "goodwill",
    });

    // Drive the counter away from the ledger behind the service's back.
    await prisma.wallet.update({ where: { id: wallet.id }, data: { balanceMinor: 999999 } });

    const rows = (await get(`/admin/wallets/?userId=${customer.id}`)).json().wallets as {
      id: string;
      balanceMinor: number;
      settledMinor: number;
      drifted: boolean;
      driftMinor: number;
    }[];
    const row = rows.find((w) => w.id === wallet.id)!;

    // 🔴 AC2, and it is the criterion that matters most here. A discrepancy the
    // detail reports and the list hides is worse than one neither reports: an
    // operator scanning a customer's wallets would read the list as a clean bill.
    // Both doors go through `getWalletSummary`, so the comparison cannot be
    // present on one and missing on the other — asserted here all the same,
    // because "they share a function" is what made the OLD defect invisible too.
    expect(row.balanceMinor).toBe(999999);
    expect(row.settledMinor).toBe(5000);
    expect(row.drifted).toBe(true);
    expect(row.driftMinor).toBe(994999);

    // The detail's answer, byte for byte the same verdict on the same wallet.
    const detail = (await get(`/admin/wallets/${wallet.id}`)).json().wallet;
    expect({ drifted: detail.drifted, driftMinor: detail.driftMinor }).toEqual({
      drifted: row.drifted,
      driftMinor: row.driftMinor,
    });
  });

  it("S4b — the other wallets on the same page are not tarred by one drifted row (#943)", async () => {
    // A per-row verdict has to be per row. A comparison computed once for the
    // page — or a flag hoisted to the envelope — would pass S4 and be wrong here.
    const customer = await asUser(app);
    const drifted = await openWallet(customer.id, { title: "Drifted" });
    const sound = await openWallet(customer.id, { title: "Sound" });
    for (const id of [drifted.id, sound.id]) {
      await post(`/admin/wallets/${id}/adjust`, {
        direction: "CREDIT",
        amountMinor: 5000,
        reason: "goodwill",
      });
    }
    await prisma.wallet.update({ where: { id: drifted.id }, data: { balanceMinor: 999999 } });

    const rows = (await get(`/admin/wallets/?userId=${customer.id}`)).json().wallets as {
      id: string;
      drifted: boolean;
    }[];
    expect(rows.find((w) => w.id === drifted.id)!.drifted).toBe(true);
    expect(rows.find((w) => w.id === sound.id)!.drifted).toBe(false);
  });

  it("S5 refuses a guest, an admin without users:manage and a customer", async () => {
    const customer = await asUser(app);
    await expectGuarded("GET", `/admin/wallets/?userId=${customer.id}`, undefined);
  });
});

// ---------------------------------------------------------------------------
describe("GET /admin/wallets/{id} — one wallet with its history", () => {
  it("S1 returns the wallet and its ledger entries", async () => {
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    await post(`/admin/wallets/${wallet.id}/adjust`, {
      direction: "CREDIT",
      amountMinor: 5000,
      reason: "goodwill",
    });

    const res = await get(`/admin/wallets/${wallet.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().wallet).toMatchObject({ id: wallet.id, balanceMinor: 5000 });
    expect(res.json().entries?.length ?? res.json().wallet.entries?.length).toBeGreaterThan(0);
  });

  it("S2 answers 404 for an unknown id", async () => {
    expectError(await get("/admin/wallets/not-a-real-id"), 404, "NOT_FOUND");
  });

  it("S2b 🔴 the history's total counts the set the rows were drawn from (#855)", async () => {
    // 🔴 Asserted on the OPERATOR's door separately, not inferred from the
    // customer's. The two reads shared a `list` + `count` pair and were wrong
    // in the same way; they now share one function, and "they share code" is
    // the assumption that let one of them be wrong unnoticed in the first
    // place. Same property, own assertion.
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    for (const amountMinor of [1000, 2000, 3000]) {
      await post(`/admin/wallets/${wallet.id}/adjust`, {
        direction: "CREDIT",
        amountMinor,
        reason: "goodwill",
      });
    }

    const all = (await get(`/admin/wallets/${wallet.id}`)).json();
    expect(all.total).toBe(3);

    // A boundary that excludes every row: the rows go, and the total with them.
    const none = (await get(`/admin/wallets/${wallet.id}?createdFrom=2030-01-01`)).json();
    expect(none.entries).toEqual([]);
    expect(none.total).toBe(0);

    // And one that keeps exactly one — the case a broken count cannot fake.
    const entries = await prisma.walletLedgerEntry.findMany({
      where: { walletId: wallet.id },
      orderBy: { createdAt: "asc" },
    });
    await prisma.walletLedgerEntry.updateMany({
      where: { id: { in: [entries[0]!.id, entries[1]!.id] } },
      data: { createdAt: new Date("2020-01-01T00:00:00.000Z") },
    });
    const one = (await get(`/admin/wallets/${wallet.id}?createdFrom=2021-01-01`)).json();
    expect(one.entries).toHaveLength(1);
    expect(one.total).toBe(1);
  });

  it("S3 🔴 a drifted counter is REPORTED, and the counter itself is still shown (#943)", async () => {
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    await post(`/admin/wallets/${wallet.id}/adjust`, {
      direction: "CREDIT",
      amountMinor: 5000,
      reason: "goodwill",
    });
    await prisma.wallet.update({ where: { id: wallet.id }, data: { balanceMinor: 999999 } });

    const w = (await get(`/admin/wallets/${wallet.id}`)).json().wallet;

    // 🔴 The counter is deliberately NOT replaced by the recomputed figure. It is
    // the column the write path guards, and an operator reconciling a wallet needs
    // to see the wrong number to know what to correct. What changes is that the
    // response now says the two disagree, and by how much.
    expect(w.balanceMinor).toBe(999999);
    expect(w.settledMinor).toBe(5000);
    expect(w.drifted).toBe(true);
    expect(w.driftMinor, "positive means the counter OVERSTATES the ledger").toBe(994999);
  });

  it("S3b — a wallet whose counter agrees with its ledger reports no drift (#943)", async () => {
    // The control. Without it, `drifted: true` on every wallet would satisfy S3,
    // and a comparison that always fires is not a comparison.
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    await post(`/admin/wallets/${wallet.id}/adjust`, {
      direction: "CREDIT",
      amountMinor: 5000,
      reason: "goodwill",
    });

    const w = (await get(`/admin/wallets/${wallet.id}`)).json().wallet;
    expect(w.balanceMinor).toBe(5000);
    expect(w.settledMinor).toBe(5000);
    expect(w.drifted).toBe(false);
    expect(w.driftMinor).toBe(0);
  });

  it("S4 🔴 the wrong number is not presented as right, and spendable money follows the ledger (AC5, #943)", async () => {
    // issue #943
    // AC5 asks that a drifted counter be surfaced rather than displayed. Either
    // shape satisfies it — recompute and show the true figure, or show the counter
    // and report the disagreement — and the second was chosen: see
    // docs/milestones/wave5-money.md §9.6.
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    await post(`/admin/wallets/${wallet.id}/adjust`, {
      direction: "CREDIT",
      amountMinor: 5000,
      reason: "goodwill",
    });
    await prisma.wallet.update({ where: { id: wallet.id }, data: { balanceMinor: 999999 } });

    const w = (await get(`/admin/wallets/${wallet.id}`)).json().wallet;
    expect(w.drifted, "the read must not present the drifted figure as sound").toBe(true);
    // And the figure that decides what can actually be spent was never the counter:
    // `availableMinor` is settled − held, so the drift cannot buy anything.
    expect(w.availableMinor).toBe(5000);
  });

  it("S4b 🔴 the write path still refuses to move money across a disagreement (AC6, #943)", async () => {
    // The read-side report is an ADDITION to the write-side refusal, not a
    // replacement for it. If surfacing drift had quietly made the adjust succeed,
    // the repair would have opened the hole it was written to close.
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    await post(`/admin/wallets/${wallet.id}/adjust`, {
      direction: "CREDIT",
      amountMinor: 5000,
      reason: "goodwill",
    });
    await prisma.wallet.update({ where: { id: wallet.id }, data: { balanceMinor: 999999 } });

    const res = await post(`/admin/wallets/${wallet.id}/adjust`, {
      direction: "CREDIT",
      amountMinor: 100,
      reason: "second goodwill",
    });
    expectError(res, 409, "CONFLICT");
    // And nothing moved: the ledger still holds exactly the one entry.
    await expectRowCount("walletLedgerEntry", { walletId: wallet.id }, 1);
  });

  it("S5 refuses a guest, an admin without users:manage and a customer", async () => {
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    await expectGuarded("GET", `/admin/wallets/${wallet.id}`, undefined);
  });
});

// ---------------------------------------------------------------------------
describe("POST /admin/wallets/{id}/adjust — creating money, with a reason", () => {
  it("S1 credits, and the balance and ledger both move", async () => {
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);

    const res = await post(`/admin/wallets/${wallet.id}/adjust`, {
      direction: "CREDIT",
      amountMinor: 5000,
      reason: "goodwill",
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted("wallet", { id: wallet.id }, { balanceMinor: 5000 });
    await expectRowCount(
      "walletLedgerEntry",
      { walletId: wallet.id, direction: "CREDIT", amountMinor: 5000 },
      1,
    );
  });

  it("S2 requires a reason and a well-formed amount", async () => {
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    const url = `/admin/wallets/${wallet.id}/adjust`;

    expectValidationError(await post(url, { direction: "CREDIT", amountMinor: 5000 }), "reason");
    expectValidationError(
      await post(url, { direction: "CREDIT", amountMinor: 5000, reason: "" }),
      "reason",
    );
    expectValidationError(
      await post(url, { direction: "NOPE", amountMinor: 1, reason: "r" }),
      "direction",
    );
    // Nothing landed while the schema was refusing.
    await expectPersisted("wallet", { id: wallet.id }, { balanceMinor: 0 });
  });

  it("S3 🔴 writes an audit row naming the admin, the wallet, the amount and the owner (AC1)", async () => {
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);

    await post(`/admin/wallets/${wallet.id}/adjust`, {
      direction: "CREDIT",
      amountMinor: 7500,
      reason: "goodwill",
    });

    const rows = await prisma.auditLog.findMany({ where: { action: "wallet.adjust" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: adminId, targetId: wallet.id });
    // The amount and the owner are on the row, which is what makes it reviewable — and, as #942
    // notes, it is also everything needed to spot a self-credit, which nothing does.
    expect(rows[0]!.metadata).toMatchObject({
      direction: "CREDIT",
      amountMinor: 7500,
      ownerUserId: customer.id,
      // 🔴 F-040: why, and the very entry it wrote.
      reason: "goodwill",
      entryId: (await prisma.walletLedgerEntry.findFirstOrThrow({ where: { walletId: wallet.id } }))
        .id,
    });
  });

  it("S4 answers 404 for an unknown wallet", async () => {
    expectError(
      await post("/admin/wallets/not-a-real-id/adjust", {
        direction: "CREDIT",
        amountMinor: 1,
        reason: "r",
      }),
      404,
      "NOT_FOUND",
    );
  });

  it("S5 refuses a guest, an admin without users:manage and a customer", async () => {
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    await expectGuarded("POST", `/admin/wallets/${wallet.id}/adjust`, {
      direction: "CREDIT",
      amountMinor: 5000,
      reason: "hijack",
    });
    await expectPersisted("wallet", { id: wallet.id }, { balanceMinor: 0 });
  });

  it("S6 an admin cannot credit their OWN wallet (#942)", async () => {
    // AC1 says in as many words that a self-credit is refused, and until this wave nothing
    // compared the wallet's owner with the acting admin — though the audit row recorded both.
    // Store credit is a tender at checkout, so this turned a user-administration capability
    // into money.
    const own = await openWallet(adminId, { title: "Mine" });

    expectError(
      await post(`/admin/wallets/${own.id}/adjust`, {
        direction: "CREDIT",
        amountMinor: 100000,
        reason: "bonus",
      }),
      403,
      "FORBIDDEN",
    );
    await expectPersisted("wallet", { id: own.id }, { balanceMinor: 0 });
    // Nothing was written to the ledger either — a refusal that leaves an entry behind has
    // already happened.
    await expectRowCount("walletLedgerEntry", { walletId: own.id }, 0);
  });

  it("S7 refuses a self-DEBIT too — the cover-up half of the same act (#942)", async () => {
    // A rule that only watches the credit direction cannot answer "did anybody move their own
    // money": correcting a balance you were not supposed to have is the other half of taking it.
    const own = await openWallet(adminId, { title: "Mine" });

    expectError(
      await post(`/admin/wallets/${own.id}/adjust`, {
        direction: "DEBIT",
        amountMinor: 1,
        reason: "tidy up",
      }),
      403,
      "FORBIDDEN",
    );
    await expectRowCount("walletLedgerEntry", { walletId: own.id }, 0);
  });

  it("S8 records the refused attempt, which is the reviewable event (#942)", async () => {
    // A refusal that leaves no row is a refusal nobody can review. The attempt is what a
    // supervisor wants to see — it is evidence whether or not it succeeded.
    const own = await openWallet(adminId, { title: "Mine" });
    await post(`/admin/wallets/${own.id}/adjust`, {
      direction: "CREDIT",
      amountMinor: 100000,
      reason: "bonus",
    });

    const rows = await prisma.auditLog.findMany({
      where: { action: "wallet.adjust_self_refused" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorId).toBe(adminId);
    expect(rows[0]?.targetId).toBe(own.id);
  });

  it("S9 another administrator may make the same adjustment (#942)", async () => {
    // The control is a second pair of eyes, not a smaller number. The refusal must not make the
    // wallet unadjustable — it makes it unadjustable BY ITS OWNER.
    const own = await openWallet(adminId, { title: "Mine" });
    const other = await asAdminWithCapability(app, ["users:manage", "wallet_adjust:manage"]);

    const res = await app.inject({
      method: "POST",
      url: `/admin/wallets/${own.id}/adjust`,
      headers: { cookie: other.cookie },
      payload: { direction: "CREDIT", amountMinor: 100000, reason: "bonus" },
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted("wallet", { id: own.id }, { balanceMinor: 100000 });
  });

  it("🔴 S10 minting store credit is its own grant — `users:manage` administers and cannot pay (#942)", async () => {
    // The half of #942 the self-credit refusal does not touch. That refusal
    // stops self-dealing; this is about how wide the door is. Store credit is a
    // TENDER at checkout, and this endpoint was gated on `users.create`, so
    // every account administrator could bring money into existence.
    //
    // 🔴 The actor holds a real, unrelated-to-wallets-being-forbidden grant —
    // `users:manage`, which reaches every OTHER route on this surface — so the
    // 403 below can only be the carve-out. An actor holding nothing would
    // collect the same 403 from the ordinary gate and prove nothing, which is
    // #1069's complaint about the orders suites.
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    const accounts = await asAdminWithCapability(app, ["users:manage"]);

    const refused = await post(
      `/admin/wallets/${wallet.id}/adjust`,
      { direction: "CREDIT", amountMinor: 100000, reason: "not mine to give" },
      accounts.cookie,
    );
    expectError(refused, 403, "FORBIDDEN");
    // Not a cent, and not a ledger row: a 403 after the write would be the
    // saved-view shape from W2.11.
    await expectPersisted("wallet", { id: wallet.id }, { balanceMinor: 0 });
    expect(await prisma.walletLedgerEntry.count({ where: { walletId: wallet.id } })).toBe(0);

    // And the same operator still administers the wallet in every other way,
    // which is what makes this a SPLIT rather than a revocation.
    expect((await get(`/admin/wallets/?userId=${customer.id}`, accounts.cookie)).statusCode).toBe(
      200,
    );
    expect((await get(`/admin/wallets/${wallet.id}`, accounts.cookie)).statusCode).toBe(200);
    expect(
      (await post(`/admin/wallets/${wallet.id}/status`, { status: "FROZEN" }, accounts.cookie))
        .statusCode,
    ).toBe(200);
  });
});

// ---------------------------------------------------------------------------
describe("POST /admin/wallets/{id}/status — freezing and reactivating", () => {
  it("S1 freezes and reactivates, and the wallet stays readable throughout (AC2)", async () => {
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    await post(`/admin/wallets/${wallet.id}/adjust`, {
      direction: "CREDIT",
      amountMinor: 50000,
      reason: "seed",
    });

    expect(
      (await post(`/admin/wallets/${wallet.id}/status`, { status: "FROZEN" })).statusCode,
    ).toBe(200);
    await expectPersisted("wallet", { id: wallet.id }, { status: "FROZEN", balanceMinor: 50000 });
    // Readable while frozen: freezing withholds spending, not visibility, and the balance is
    // untouched — a freeze that zeroed the figure would look like a refund to the customer.
    expect((await get(`/admin/wallets/${wallet.id}`)).statusCode).toBe(200);

    expect(
      (await post(`/admin/wallets/${wallet.id}/status`, { status: "ACTIVE" })).statusCode,
    ).toBe(200);
    await expectPersisted("wallet", { id: wallet.id }, { status: "ACTIVE", balanceMinor: 50000 });
  });

  it("🔴 S1b a freeze says why, since when and by whom, to staff and not to its owner (#348)", async () => {
    const customer = await asUser(app);
    const wallet = await walletRepo.ensureWallet({
      ownerUserId: customer.id,
      currencyCode: "EUR",
      code: "main-eur",
      title: "Store credit",
      isDefault: true,
    });
    const set = async (body: Record<string, unknown>) => {
      const res = await post(`/admin/wallets/${wallet.id}/status`, body);
      expect(res.statusCode, res.body).toBe(200);
      return res.json().wallet.freeze;
    };
    const first = await set({ status: "FROZEN", reason: "  Two cards, one person  " });
    expect(first).toMatchObject({
      at: expect.any(String),
      reason: "Two cards, one person",
      by: { id: expect.any(String), deleted: false },
      depositId: null,
    });
    // Pressed again without a word, nothing that was known is lost.
    expect(await set({ status: "FROZEN" })).toEqual(first);
    expect((await get(`/admin/wallets/${wallet.id}`)).json().wallet.freeze).toEqual(first);
    const listed = (await get(`/admin/wallets/?userId=${customer.id}`)).json().wallets;
    expect(listed[0].freeze).toEqual(first);

    const own = await app.inject({
      method: "GET",
      url: `/me/wallets/${wallet.id}`,
      headers: { cookie: customer.cookie },
    });
    expect(own.statusCode, own.body).toBe(200);
    expect(own.body).not.toContain("Two cards");
    expect(own.json().wallet).not.toHaveProperty("freeze");

    // One frozen before the reason was kept: its first word since is shown.
    await prisma.wallet.update({
      where: { id: wallet.id },
      data: { frozenAt: null, frozenReason: null, frozenById: null },
    });
    expect((await get(`/admin/wallets/${wallet.id}`)).json().wallet.freeze).toBeNull();
    expect(await set({ status: "FROZEN", reason: "Still open" })).toMatchObject({
      at: expect.any(String),
      reason: "Still open",
    });

    expect(await set({ status: "ACTIVE" })).toBeNull();
    expect(await set({ status: "FROZEN" })).toMatchObject({ reason: null });
  });

  it("S2 🔴 a frozen wallet cannot be spent at checkout, and reactivating restores it (AC2)", async () => {
    const customer = await asUser(app);
    const wallet = await walletRepo.ensureWallet({
      ownerUserId: customer.id,
      currencyCode: "EUR",
      code: "main-eur",
      title: "Store credit",
      isDefault: true,
    });
    await walletRepo.appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 60000,
      kind: "ADMIN_ADJUST",
      reason: "seed",
    });
    const product = await makeProduct(`bag${unique()}`, 50000);

    // Frozen: the wallet must not pay, and the order must fall to the card rather than fail.
    expect(
      (await post(`/admin/wallets/${wallet.id}/status`, { status: "FROZEN" })).statusCode,
    ).toBe(200);
    await cartWith(customer.cookie, product.id);
    const frozenCheckout = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: customer.cookie },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true, useWallet: true },
    });
    expect(frozenCheckout.statusCode, `checkout failed: ${frozenCheckout.body.slice(0, 200)}`).toBe(
      201,
    );
    expect(
      frozenCheckout.json().order.walletAppliedCents,
      "a frozen wallet must contribute nothing",
    ).toBe(0);
    // And the money is still there — refusing to spend it is not the same as taking it.
    await expectPersisted("wallet", { id: wallet.id }, { balanceMinor: 60000 });

    // Reactivated: an IDENTICAL purchase now draws on it.
    //
    // 🔴 A second piece, and an emptied basket. This used to check out the SAME
    // one-of-one piece twice, which worked only because of the defect #863
    // reports — a cart's hold stayed with the cart, so a second checkout re-used
    // it. Since W3.9 the hold moves to the order and the second checkout is
    // correctly refused. The assertions are untouched; the fixture is, because
    // the old one depended on a defect.
    expect(
      (await post(`/admin/wallets/${wallet.id}/status`, { status: "ACTIVE" })).statusCode,
    ).toBe(200);
    await prisma.cartLine.deleteMany({ where: { cart: { userId: customer.id } } });
    const second = await makeProduct(`bag${unique()}`, 50000);
    await cartWith(customer.cookie, second.id);
    const activeCheckout = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: customer.cookie },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true, useWallet: true },
    });
    expect(activeCheckout.statusCode, `checkout failed: ${activeCheckout.body.slice(0, 200)}`).toBe(
      201,
    );
    expect(
      activeCheckout.json().order.walletAppliedCents,
      "reactivating must restore spending, or the freeze is one-way",
    ).toBe(50000);
  });

  it("S3 refuses a status the schema does not know, and an unknown wallet", async () => {
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    expectValidationError(
      await post(`/admin/wallets/${wallet.id}/status`, { status: "MELTED" }),
      "status",
    );
    expectError(
      await post("/admin/wallets/not-a-real-id/status", { status: "FROZEN" }),
      404,
      "NOT_FOUND",
    );
  });

  it("S4 refuses a guest, an admin without users:manage and a customer", async () => {
    const customer = await asUser(app);
    const wallet = await openWallet(customer.id);
    await expectGuarded("POST", `/admin/wallets/${wallet.id}/status`, { status: "FROZEN" });
    await expectPersisted("wallet", { id: wallet.id }, { status: "ACTIVE" });
  });
});

async function makeProduct(slug: string, priceCents: number) {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: slug,
      slug,
      status: "PUBLISHED",
      data: { price_cents: priceCents, availability: "in_stock", reference: `REF-${slug}` },
    },
  });
}

async function cartWith(customerCookie: string, productId: string) {
  await app.inject({
    method: "POST",
    url: "/cart/lines",
    headers: { cookie: customerCookie },
    payload: { productId },
  });
}

// ---------------------------------------------------------------------------
describe("POST /admin/wallets/backfill — provisioning the wallets that predate the feature", () => {
  it("S1 🔴 is idempotent: a second run provisions nothing new (AC3)", async () => {
    await asUser(app);
    await asUser(app);
    const before = await prisma.wallet.count();

    expect((await post("/admin/wallets/backfill", {})).statusCode).toBe(200);
    const afterFirst = await prisma.wallet.count();
    expect(
      afterFirst,
      "the first run must actually do something, or S1 proves nothing",
    ).toBeGreaterThan(before);

    expect((await post("/admin/wallets/backfill", {})).statusCode).toBe(200);
    // Asserted over the rows rather than over the response, which is what the criterion asks for:
    // a backfill that reported "0 created" while creating duplicates would satisfy a response
    // assertion and fail this one.
    expect(await prisma.wallet.count(), "the second run must create nothing").toBe(afterFirst);
  });

  it("🔴 S2b a new default replaces the old one in its currency, and a backfill takes none away (#348)", async () => {
    const user = await asUser(app);
    const open = async (code: string, isDefault: boolean, currencyCode = "EUR") => {
      const res = await post("/admin/wallets/", {
        ownerUserId: user.id,
        currencyCode,
        code,
        title: code,
        isDefault,
      });
      expect(res.statusCode, res.body).toBe(201);
    };
    const defaults = async () =>
      (
        await prisma.wallet.findMany({
          where: { ownerUserId: user.id, isDefault: true },
          orderBy: { code: "asc" },
        })
      ).map((wallet) => wallet.code);

    await prisma.currency.create({ data: { code: "USD", name: "Dollar", symbol: "$" } });
    await open("first", true);
    await open("dollars", true, "USD");
    await open("second", true);
    // The dollar one is another currency's default, and stays.
    expect(await defaults()).toEqual(["dollars", "second"]);
    await open("third", false);
    expect(await defaults()).toEqual(["dollars", "second"]);

    // The automatic one is made beside the operator's choice, not over it.
    await post("/admin/wallets/backfill", {});
    expect(await prisma.wallet.count({ where: { ownerUserId: user.id } })).toBe(5);
    expect(await defaults()).toEqual(["dollars", "second"]);
  });

  it("S2 gives every user exactly one default wallet, and no user two", async () => {
    const one = await asUser(app);
    const two = await asUser(app);

    await post("/admin/wallets/backfill", {});

    for (const user of [one, two]) {
      const defaults = await prisma.wallet.count({
        where: { ownerUserId: user.id, isDefault: true },
      });
      expect(defaults, `user ${user.id} must end with exactly one default wallet`).toBe(1);
    }
  });

  it("S3 refuses a guest, an admin without users:manage and a customer", async () => {
    await asUser(app);
    const before = await prisma.wallet.count();
    await expectGuarded("POST", "/admin/wallets/backfill", {});
    expect(await prisma.wallet.count()).toBe(before);
  });
});

// ---------------------------------------------------------------------------
describe("GET /admin/wallets/ — the feature gate over the whole surface (AC4)", () => {
  /** Every endpoint in the bundle, addressable without a real wallet existing. */
  const ALL_SIX: [string, string, unknown][] = [
    ["GET", "/admin/wallets/?userId=someone", undefined],
    ["POST", "/admin/wallets/", { ownerUserId: "x", currencyCode: "EUR", title: "T", code: "c" }],
    ["POST", "/admin/wallets/backfill", {}],
    ["GET", "/admin/wallets/placeholder-id", undefined],
    ["POST", "/admin/wallets/placeholder-id/status", { status: "FROZEN" }],
    [
      "POST",
      "/admin/wallets/placeholder-id/adjust",
      { direction: "CREDIT", amountMinor: 1, reason: "r" },
    ],
  ];

  it("S1 🔴 404s all six endpoints when the wallet feature is off", async () => {
    await prisma.featureFlag.upsert({
      where: { key: "wallet" },
      update: { enabled: false },
      create: { key: "wallet", enabled: false },
    });
    await bustFeatureStatesCache();

    for (const [method, url, body] of ALL_SIX) {
      const res = await request(method, url, body);
      // 404 rather than 403: with the feature off the surface does not exist, and saying
      // "forbidden" would confirm to an unauthorised caller that it otherwise would.
      expect(res.statusCode, `${method} ${url} should not exist while the flag is off`).toBe(404);
    }
  });

  it("S2 hides the admin nav item while the flag is off, and shows it when on", async () => {
    const staff = await asAdmin(app, ["users:manage", "settings:manage", "wallet_adjust:manage"]);

    await prisma.featureFlag.upsert({
      where: { key: "wallet" },
      update: { enabled: false },
      create: { key: "wallet", enabled: false },
    });
    await bustFeatureStatesCache();
    const off = await get("/admin/navigation", staff.cookie);
    expect(off.statusCode).toBe(200);
    expect(off.body, "the nav must not offer a page the API 404s").not.toContain(
      "commerce.wallets",
    );

    await enableWallet();
    const on = await get("/admin/navigation", staff.cookie);
    expect(on.body).toContain("commerce.wallets");
  });

  it("S3 the same six answer normally once the flag is on", async () => {
    // The other half of a feature-gate assertion, and the one that keeps S1 honest: a gate that
    // 404s everything unconditionally would pass S1 and fail here.
    const customer = await asUser(app);
    expect((await get(`/admin/wallets/?userId=${customer.id}`)).statusCode).toBe(200);
    expect((await post("/admin/wallets/backfill", {})).statusCode).toBe(200);
    const wallet = await openWallet(customer.id);
    expect((await get(`/admin/wallets/${wallet.id}`)).statusCode).toBe(200);
    expect(
      (await post(`/admin/wallets/${wallet.id}/status`, { status: "FROZEN" })).statusCode,
    ).toBe(200);
    expect(
      (
        await post(`/admin/wallets/${wallet.id}/adjust`, {
          direction: "CREDIT",
          amountMinor: 100,
          reason: "r",
        })
      ).statusCode,
    ).toBe(200);
  });
});
