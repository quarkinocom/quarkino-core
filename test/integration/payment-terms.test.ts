import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SENT = { accepted: 1, duplicates: 0, skipped: [], notEnqueued: 0, failed: 0 };
const notifyMock = vi.hoisted(() => ({
  notify: vi.fn(async (_event: string, _context: unknown, _options: Record<string, unknown>) => ({
    accepted: 1,
    duplicates: 0,
    skipped: [] as string[],
    notEnqueued: 0,
    failed: 0,
  })),
}));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
const { listOutstandingInvoices, sweepOverdueInvoices } =
  await import("../../src/services/invoice/outstanding.service.js");
const { resolvePaymentTermDays, PAYMENT_TERM_DAYS_KEY } =
  await import("../../src/services/commerce/commerce-settings.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");

/**
 * Payment terms and the due date (M40 T40.2f).
 *
 * Not in issue #73 — surfaced by the Quark study, which carries `due_at` on the
 * invoice. A business buyer on net-30 is ordinary, and the order desk makes
 * assisted sales to exactly those buyers.
 *
 * The regression guard is AC2 and it is the most important test here: a shop
 * that does not use terms must see no change whatsoever.
 */
describe("payment terms on an invoice (M40 T40.2f)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
    vi.clearAllMocks();
  });

  async function issued(
    number: string,
    termDays: number | null,
    at = new Date(),
    contact: { email?: string | null; phone?: string } = {},
  ) {
    const order = await makeFiscalOrder({
      number,
      paidAt: at,
      lines: [{ title: "Piece", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
    });
    if (termDays !== null) {
      await prisma.order.update({
        where: { id: order.id },
        data: { paymentTermDays: termDays, ...contact },
      });
    }
    const reloaded = await findOrderById(order.id);
    const document = await prisma.$transaction((tx) =>
      issueInvoiceForOrder(tx, reloaded!, { at, effectiveAt: at }),
    );
    return { orderId: order.id, documentId: document!.id };
  }

  // --- AC2: the regression guard, first ------------------------------------

  it("leaves a shop that does not use terms exactly as it was", async () => {
    const at = new Date(Date.UTC(2026, 4, 10));
    const { documentId } = await issued("ORD-T001", null, at);

    const document = await prisma.legalDocument.findUniqueOrThrow({ where: { id: documentId } });
    expect(document.paymentTermDays).toBe(0);
    // Due on issue — which is what every storefront order has always been.
    expect(document.dueAt.toISOString()).toBe(document.issuedAt.toISOString());
  });

  // --- AC1: net-30, stored rather than derived -----------------------------

  it("stores a net-30 due date thirty days from issue", async () => {
    const at = new Date(Date.UTC(2026, 4, 10));
    const { documentId } = await issued("ORD-T002", 30, at);

    const document = await prisma.legalDocument.findUniqueOrThrow({ where: { id: documentId } });
    expect(document.paymentTermDays).toBe(30);
    expect(document.dueAt.toISOString()).toBe(new Date(Date.UTC(2026, 5, 9)).toISOString());
  });

  it("keeps the due date it was issued with when the default changes afterwards", async () => {
    const at = new Date(Date.UTC(2026, 4, 10));
    const { documentId } = await issued("ORD-T003", 30, at);
    const before = await prisma.legalDocument.findUniqueOrThrow({ where: { id: documentId } });

    await prisma.setting.upsert({
      where: { key: PAYMENT_TERM_DAYS_KEY },
      update: { value: 90 },
      create: {
        key: PAYMENT_TERM_DAYS_KEY,
        value: 90,
        group: "commerce",
        type: "NUMBER",
        label: "terms",
      },
    });

    const after = await prisma.legalDocument.findUniqueOrThrow({ where: { id: documentId } });
    // Stored at issue, not derived at read time. A due date is part of what the
    // document SAID.
    expect(after.dueAt.toISOString()).toBe(before.dueAt.toISOString());
  });

  // --- the resolution order -------------------------------------------------

  it("prefers the order's own terms over the instance default", async () => {
    await prisma.setting.upsert({
      where: { key: PAYMENT_TERM_DAYS_KEY },
      update: { value: 14 },
      create: {
        key: PAYMENT_TERM_DAYS_KEY,
        value: 14,
        group: "commerce",
        type: "NUMBER",
        label: "terms",
      },
    });
    // What the desk agreed on the phone wins over what the instance defaults to,
    // and survives the default being changed afterwards.
    expect(await resolvePaymentTermDays(30)).toBe(30);
    expect(await resolvePaymentTermDays(null)).toBe(14);
    expect(await resolvePaymentTermDays(0)).toBe(0);
  });

  it("falls back to immediate on an unreadable or negative default", async () => {
    await prisma.setting.upsert({
      where: { key: PAYMENT_TERM_DAYS_KEY },
      update: { value: -5 },
      create: {
        key: PAYMENT_TERM_DAYS_KEY,
        value: -5,
        group: "commerce",
        type: "NUMBER",
        label: "terms",
      },
    });
    // "Due before it was issued" is not a state to invent.
    expect(await resolvePaymentTermDays(null)).toBe(0);
  });

  // --- AC5: the outstanding report ------------------------------------------

  it("lists unpaid invoices past due, oldest debt first, with their ages", async () => {
    const older = new Date(Date.UTC(2026, 0, 10));
    const newer = new Date(Date.UTC(2026, 2, 10));
    const { orderId: a } = await issued("ORD-T010", 30, older);
    const { orderId: b } = await issued("ORD-T011", 30, newer);
    for (const id of [a, b]) {
      await prisma.order.update({ where: { id }, data: { paymentStatus: "PENDING" } });
    }

    const asOf = new Date(Date.UTC(2026, 5, 1));
    const outstanding = await listOutstandingInvoices(asOf);

    expect(outstanding).toHaveLength(2);
    // The one at risk is the one that has been owing longest.
    expect(outstanding[0]!.orderNumber).toBe("ORD-T010");
    expect(outstanding[0]!.ageDays).toBeGreaterThan(outstanding[1]!.ageDays);
    expect(outstanding[0]!.grossMinor).toBe(122_00);
  });

  // --- AC4: a paid invoice is not outstanding ------------------------------

  it("leaves a paid invoice out of the report and sends it no reminder", async () => {
    const at = new Date(Date.UTC(2026, 0, 10));
    const { orderId } = await issued("ORD-T020", 30, at);
    // The fixture already marks the order PAID; that is the whole point — the
    // document cannot carry a payment flag, so settlement is read from the order.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).paymentStatus).toBe(
      "PAID",
    );

    const asOf = new Date(Date.UTC(2026, 5, 1));
    expect(await listOutstandingInvoices(asOf)).toEqual([]);

    const result = await sweepOverdueInvoices(asOf);
    expect(result.notified).toBe(0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  // --- AC3: the reminder, once ----------------------------------------------

  it("reminds a buyer on terms once, with a stable dedupe key", async () => {
    const at = new Date(Date.UTC(2026, 0, 10));
    const { orderId, documentId } = await issued("ORD-T030", 30, at);
    await prisma.order.update({ where: { id: orderId }, data: { paymentStatus: "PENDING" } });

    const asOf = new Date(Date.UTC(2026, 5, 1));
    const first = await sweepOverdueInvoices(asOf);
    expect(first.notified).toBe(1);

    const call = notifyMock.notify.mock.calls[0]!;
    expect(call[0]).toBe("invoice.overdue");
    expect(call[1]).toMatchObject({ formattedTotal: "EUR 122.00" });
    // Once per DOCUMENT, ever: the key covers a sweep that stopped half way, and
    // the row in `invoice_overdue_notices` every one after it.
    expect(call[2]).toMatchObject({ dedupeKey: `invoice.overdue-${documentId}` });

    notifyMock.notify.mockClear();
    expect((await sweepOverdueInvoices(asOf)).notified).toBe(0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
    // Still owed, and still in the list of what is.
    expect(await listOutstandingInvoices(asOf)).toHaveLength(1);
  });

  it("🔴 a message that could not be handed over is tried again by the next sweep", async () => {
    const { orderId } = await issued("ORD-T033", 30, new Date(Date.UTC(2026, 0, 10)));
    await prisma.order.update({ where: { id: orderId }, data: { paymentStatus: "PENDING" } });
    const asOf = new Date(Date.UTC(2026, 5, 1));
    // `notify()` swallows its errors and counts them.
    for (const lost of [{ failed: 1 }, { notEnqueued: 1 }]) {
      notifyMock.notify.mockResolvedValueOnce({ ...SENT, ...lost });
      expect((await sweepOverdueInvoices(asOf)).notified).toBe(0);
    }
    expect((await sweepOverdueInvoices(asOf)).notified).toBe(1);
  });

  it("🔴 tells nobody of an order that was cancelled before it was paid", async () => {
    const { orderId } = await issued("ORD-T034", 30, new Date(Date.UTC(2026, 0, 10)));
    await prisma.order.update({
      where: { id: orderId },
      data: { paymentStatus: "PENDING", cancelledAt: new Date(Date.UTC(2026, 0, 12)) },
    });
    const asOf = new Date(Date.UTC(2026, 5, 1));
    expect((await sweepOverdueInvoices(asOf)).notified).toBe(0);
    expect(await listOutstandingInvoices(asOf)).toEqual([]);
  });

  it("🔴 the upgrade counts what fell due before it as told, and nothing else", async () => {
    const day = 24 * 60 * 60 * 1000;
    const past = await issued("ORD-T035", 30, new Date(Date.now() - 60 * day));
    const next = await issued("ORD-T036", 30, new Date(Date.now() - 29 * day));
    for (const { orderId } of [past, next]) {
      await prisma.order.update({ where: { id: orderId }, data: { paymentStatus: "PENDING" } });
    }
    const sql = readFileSync(
      "prisma/migrations/20270301090300_invoice_overdue_notices/migration.sql",
      "utf8",
    );
    await prisma.$executeRawUnsafe(sql.slice(sql.indexOf("INSERT INTO")));

    expect((await sweepOverdueInvoices()).notified).toBe(0);
    const later = new Date(Date.now() + 2 * day);
    expect((await sweepOverdueInvoices(later)).notified).toBe(1);
    const told = notifyMock.notify.mock.calls.map(([, , options]) => options.dedupeKey);
    expect(told).toEqual([`invoice.overdue-${next.documentId}`]);
  });

  it("🔴 reminds a buyer with a phone alone at the phone, and one with both by email alone (#356)", async () => {
    const at = new Date(Date.UTC(2026, 0, 10));
    const contacts = {
      "ORD-T031": { email: null, phone: "+15550100001" },
      "ORD-T032": { email: "both@example.com", phone: "+15550100002" },
    };
    for (const [number, contact] of Object.entries(contacts)) {
      const { orderId } = await issued(number, 30, at, contact);
      await prisma.order.update({ where: { id: orderId }, data: { paymentStatus: "PENDING" } });
    }
    const result = await sweepOverdueInvoices(new Date(Date.UTC(2026, 5, 1)));
    expect(result.notified).toBe(2);
    expect(
      notifyMock.notify.mock.calls
        .map(([, , options]) => [options.user, options.addressesByKind])
        .sort(),
    ).toEqual([
      ["+15550100001", true],
      ["both@example.com", true],
    ]);
  });

  it("never reminds about an invoice that was never on terms", async () => {
    const at = new Date(Date.UTC(2026, 0, 10));
    const { orderId } = await issued("ORD-T040", null, at);
    await prisma.order.update({ where: { id: orderId }, data: { paymentStatus: "PENDING" } });

    const asOf = new Date(Date.UTC(2026, 5, 1));
    const outstanding = await listOutstandingInvoices(asOf);
    // It IS outstanding — unpaid and past a due date equal to its issue date —
    // and it is deliberately not reminded about: every unpaid storefront order
    // would otherwise become an overdue notice the instant it was issued.
    // Chasing a payment that was never on terms is dunning, a different feature.
    expect(outstanding).toHaveLength(1);
    const result = await sweepOverdueInvoices(asOf);
    expect(result.notified).toBe(0);
  });
});
