import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.25(d) — the admin transactions grid. Proves the payment ledger is
 * readable as a filtered, paginated table (the Quark transactions page's twin):
 * by status, provider, tracking code and amount range; that it never leaks a
 * credential; and that it needs `orders:manage`.
 */

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const repo = await import("../../src/repositories/payments/payment-transaction.repository.js");

describe("admin transactions grid (T29.25d)", () => {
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

  /** Three transactions: a PENDING stripe one, a CONFIRMED and a FAILED offline. */
  async function seedLedger() {
    const stripe = await repo.createPaymentTransaction({
      organizationId: null,
      providerKey: "stripe",
      amountMinor: 10000,
      currencyCode: "EUR",
      idempotencyKey: "t-stripe",
    });
    const confirmed = await repo.createPaymentTransaction({
      organizationId: null,
      providerKey: "offline",
      amountMinor: 50000,
      currencyCode: "EUR",
      idempotencyKey: "t-confirmed",
    });
    await repo.settlePaymentTransaction(confirmed.id, "CONFIRMED");
    const failed = await repo.createPaymentTransaction({
      organizationId: null,
      providerKey: "offline",
      amountMinor: 30000,
      currencyCode: "EUR",
      idempotencyKey: "t-failed",
    });
    await repo.settlePaymentTransaction(failed.id, "FAILED");
    return { stripe, confirmed, failed };
  }

  const list = (cookie: string, qs = "") =>
    app.inject({ method: "GET", url: `/admin/payments/transactions${qs}`, headers: { cookie } });

  it("lists every transaction newest-first with a tracking code, no secrets", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    await seedLedger();
    const res = await list(cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(3);
    expect(body.transactions).toHaveLength(3);
    expect(body.transactions[0].trackingCode).toMatch(/^PAY-\d{4}-\d{6}$/);
    // Credentials never appear (the ledger holds none, but assert the shape).
    expect(JSON.stringify(body)).not.toContain("credential");
    expect(res.headers["cache-control"]).toContain("no-store");
  });

  it("filters by status, provider and amount range", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    await seedLedger();

    expect((await list(cookie, "?status=CONFIRMED")).json().total).toBe(1);
    expect((await list(cookie, "?status=FAILED")).json().total).toBe(1);

    const offline = (await list(cookie, "?providerKey=offline")).json();
    expect(offline.total).toBe(2);
    expect(
      offline.transactions.every((t: { providerKey: string }) => t.providerKey === "offline"),
    ).toBe(true);

    // amountMin 40000 keeps only the €500 one.
    const dear = (await list(cookie, "?amountMin=40000")).json();
    expect(dear.total).toBe(1);
    expect(dear.transactions[0].amountMinor).toBe(50000);
    // A window that spans the €100–€300 pair.
    expect((await list(cookie, "?amountMin=10000&amountMax=30000")).json().total).toBe(2);
  });

  it("filters by tracking code and paginates", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    const { stripe } = await seedLedger();

    const byCode = (await list(cookie, `?trackingCode=${stripe.trackingCode}`)).json();
    expect(byCode.total).toBe(1);
    expect(byCode.transactions[0].id).toBe(stripe.id);

    const paged = (await list(cookie, "?pageSize=2&page=1")).json();
    expect(paged.total).toBe(3);
    expect(paged.transactions).toHaveLength(2);
    expect(paged.page).toBe(1);
    expect(paged.pageSize).toBe(2);
  });

  // --- the two defects #544 was raised for (T544.5) --------------------------

  it("a date-only range covers the whole day it names, and excludes the boundary", async () => {
    // The defect: `createdTo` was compared with `lte`, so the bound was
    // inclusive and a caller naming a day got one instant of the next one too.
    // Half-open bounds are what make two adjacent windows tile — every row in
    // exactly one — and only a row sitting ON the boundary can tell them apart,
    // which is why one is seeded there. Without it the test passes under either
    // operator and proves nothing.
    const cookie = await adminCookie("SUPER_ADMIN");
    const { stripe, confirmed } = await seedLedger();
    // A date in the PAST: the other rows are created now, and "now" would sit
    // inside a window naming today — which is how this test first failed.
    await prisma.paymentTransaction.update({
      where: { id: stripe.id },
      data: { createdAt: new Date("2020-06-15T14:30:00Z") },
    });
    await prisma.paymentTransaction.update({
      where: { id: confirmed.id },
      data: { createdAt: new Date("2020-06-16T00:00:00Z") },
    });

    const res = await list(cookie, "?createdFrom=2020-06-15&createdTo=2020-06-16");
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(1);
    expect(res.json().transactions[0].id).toBe(stripe.id);

    // …and the excluded row is the first row of the NEXT window, not a lost one.
    const next = await list(cookie, "?createdFrom=2020-06-16&createdTo=2020-06-17");
    expect(next.json().total).toBe(1);
    expect(next.json().transactions[0].id).toBe(confirmed.id);
  });

  it("refuses an unparseable date instead of returning the whole table", async () => {
    // The worse defect: `parseDate` returned undefined, the predicate vanished,
    // and the caller got 200 with every row — a filter that failed silently,
    // which is the failure mode this contract exists to remove.
    const cookie = await adminCookie("SUPER_ADMIN");
    await seedLedger();
    const res = await list(cookie, "?createdTo=tuesday");
    expect(res.statusCode).toBe(400);
  });

  it("sorts by amount, and refuses a sort that is not declared", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    await seedLedger();
    const sorted = await list(cookie, "?sort=amount");
    expect(sorted.json().transactions.map((t: { amountMinor: number }) => t.amountMinor)).toEqual([
      10000, 30000, 50000,
    ]);
    expect((await list(cookie, "?sort=idempotencyKey")).statusCode).toBe(400);
  });

  it("needs orders:manage (403 for an EDITOR)", async () => {
    const editor = await adminCookie("EDITOR");
    expect((await list(editor)).statusCode).toBe(403);
  });
});
